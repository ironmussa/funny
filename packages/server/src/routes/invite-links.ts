/**
 * Invite link routes for the central server.
 *
 * Public routes (mounted before auth middleware):
 * - GET  /api/invite-links/verify/:token — validate a token
 * - POST /api/invite-links/register — register + join org via token
 *
 * Protected routes (mounted after auth middleware):
 * - POST   /api/invite-links — create an invite link
 * - GET    /api/invite-links — list invite links for the active org
 * - DELETE /api/invite-links/:id — revoke an invite link
 * - POST   /api/invite-links/accept — accept an invite link (existing user)
 */

import { randomBytes } from 'crypto';

import { orgRoleToRole, roleAtLeast, type OrgRole, type Role } from '@funny/shared/auth/roles';
import { optionalField, requiredText } from '@funny/shared/validation/body-helpers';
import { eq, and, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db } from '../db/index.js';
import { inviteLinks, user as userTable } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { auth } from '../lib/auth.js';
import { log } from '../lib/logger.js';
import { validatePasswordStrength } from '../lib/password-policy.js';
import { authorizer } from '../lib/server-authorizer.js';
import { hashToken, readStoredToken, storeToken } from '../lib/stored-token.js';
import type { ServerEnv } from '../lib/types.js';
import { isActiveAccount } from '../services/account-state.js';
import { parseJsonBody } from '../validation/request.js';

// ── Helpers ──────────────────────────────────────────────

function parseNum(val: string | null | undefined): number | null {
  if (val == null) return null;
  const n = parseInt(val, 10);
  return isNaN(n) ? null : n;
}

async function validateToken(token: string) {
  const [link] = await db
    .select()
    .from(inviteLinks)
    .where(and(eq(inviteLinks.tokenHash, hashToken(token)), eq(inviteLinks.revoked, '0')));

  if (!link) return { error: 'Invalid or expired invite link' as const, status: 404 as const };

  if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
    return { error: 'This invite link has expired' as const, status: 410 as const };
  }

  const maxUses = parseNum(link.maxUses);
  const useCount = parseNum(link.useCount) ?? 0;
  if (maxUses !== null && useCount >= maxUses) {
    return {
      error: 'This invite link has reached its maximum uses' as const,
      status: 410 as const,
    };
  }

  if (!(await creatorMayStillGrant(link))) {
    audit({
      action: 'invite.creator_lost_authority',
      actorId: link.createdBy,
      detail: 'Invite link refused: its creator can no longer grant its role',
      meta: { linkId: link.id, orgId: link.organizationId, role: link.role },
    });
    return { error: 'Invalid or expired invite link' as const, status: 404 as const };
  }

  return { link, useCount };
}

/**
 * Whether the link's creator could still make it: their account is in use and
 * they are an admin of the organization, with at least the role it grants. A
 * member who was removed or demoted knows the links they made.
 */
async function creatorMayStillGrant(link: typeof inviteLinks.$inferSelect): Promise<boolean> {
  if (!(await isActiveAccount(link.createdBy))) return false;
  const role = await authorizer.effectiveRole(link.createdBy, 'org', link.organizationId);
  return role !== null && roleAtLeast(role, 'admin') && mayGrant(role, link.role);
}

/** Whether a member with `role` may hand out a link that grants `linkRole`. */
function mayGrant(role: Role, linkRole: string): boolean {
  // SAFETY: invite_links.role is written only below, from INVITE_LINK_ROLES.
  return roleAtLeast(role, orgRoleToRole(linkRole as OrgRole));
}

/**
 * Security H10: atomically reserve a use-count slot on the invite link.
 *
 * The previous implementation validated `useCount < maxUses` in a separate
 * SELECT, then later issued `UPDATE ... SET useCount = useCount + 1`. Two
 * concurrent registrations could both pass the SELECT and both increment,
 * letting `maxUses` be exceeded. We now increment inside a single conditional
 * UPDATE that also re-checks revocation / expiry / remaining capacity. Returns
 * `true` when the slot was reserved, `false` when a racing caller won it.
 */
async function reserveInviteSlot(linkId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const reserved = await db
    .update(inviteLinks)
    .set({
      useCount: sql`CAST((CAST(${inviteLinks.useCount} AS INTEGER) + 1) AS TEXT)`,
    })
    .where(
      and(
        eq(inviteLinks.id, linkId),
        eq(inviteLinks.revoked, '0'),
        sql`(${inviteLinks.maxUses} IS NULL OR CAST(${inviteLinks.useCount} AS INTEGER) < CAST(${inviteLinks.maxUses} AS INTEGER))`,
        sql`(${inviteLinks.expiresAt} IS NULL OR ${inviteLinks.expiresAt} > ${now})`,
      ),
    )
    .returning({ id: inviteLinks.id });
  return reserved.length > 0;
}

/**
 * Best-effort release of a previously reserved slot. Called when the
 * downstream side effect (user creation, org join) fails after the slot was
 * reserved. A successful prior call to `reserveInviteSlot` guarantees
 * `useCount >= 1`, so an unconditional decrement is safe.
 */
async function releaseInviteSlot(linkId: string): Promise<void> {
  try {
    await db
      .update(inviteLinks)
      .set({
        useCount: sql`CAST((CAST(${inviteLinks.useCount} AS INTEGER) - 1) AS TEXT)`,
      })
      .where(eq(inviteLinks.id, linkId));
  } catch (err: any) {
    log.warn('Failed to release reserved invite slot', {
      namespace: 'invite',
      linkId,
      error: err?.message ?? String(err),
    });
  }
}

// Better Auth's organization plugin methods are not fully typed in the
// inferred API surface — cast to `any` for the invitation-related calls.
function orgApi() {
  // SAFETY: the organization plugin is registered in lib/auth.ts, so `addMember` and
  // the invitation methods exist on auth.api at runtime; only their types are missing.
  return auth.api as any;
}

/**
 * Add the user to the organization with the link's role.
 *
 * A server-side `addMember` call: the user being added holds no role in the
 * org yet, so Better Auth's invitation flow (invite + accept with the user's
 * own session) is refused for lack of `invitation:create` (issue #189). The
 * invite link itself is the authorization, checked by the caller.
 */
async function addUserToOrg(userId: string, orgId: string, role: string): Promise<void> {
  await orgApi().addMember({ body: { userId, role, organizationId: orgId } });
}

function setCookiesOf(headers: Headers): string[] {
  // SAFETY: `raw()` exists only on node-fetch style Headers; the optional calls
  // yield undefined (then []) on a Headers without it.
  return headers.getSetCookie?.() ?? (headers as any).raw?.()?.['set-cookie'] ?? [];
}

function appendSetCookies(c: Context, cookies: string[]): void {
  for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true });
}

/** Request headers carrying the session that a sign-in response just set. */
function sessionHeadersFrom(signInHeaders: Headers): Headers {
  const cookie = setCookiesOf(signInHeaders)
    .map((c) => c.split(';')[0])
    .join('; ');
  return new Headers({ cookie });
}

/** Why switching the active organization failed: the HTTP status or the thrown message. */
interface SetActiveOrgFailure {
  status?: number;
  error?: string;
}

/**
 * Best-effort: make the org the active one of the session in `headers`, and
 * return the Set-Cookie values to forward (the refreshed session cache). The
 * membership already exists, so a failure only costs the user an org switch.
 */
async function setActiveOrg(orgId: string, headers: Headers): Promise<string[]> {
  let failure: SetActiveOrgFailure;
  try {
    const res: Response = await orgApi().setActiveOrganization({
      headers,
      body: { organizationId: orgId },
      asResponse: true,
    });
    if (res.ok) return setCookiesOf(res.headers);
    failure = { status: res.status };
  } catch (err: any) {
    failure = { error: err?.message ?? String(err) };
  }
  log.warn('Failed to set the active organization after joining via invite', {
    namespace: 'invite',
    orgId,
    ...failure,
  });
  return [];
}

/**
 * Undo an invite registration whose org join failed: delete the account just
 * created (so the username can be used again) and release the reserved slot.
 */
async function rollBackRegistration(userId: string, linkId: string): Promise<void> {
  try {
    await (await auth.$context).internalAdapter.deleteUser(userId);
  } catch (err: any) {
    log.error('Failed to delete the account of a failed invite registration', {
      namespace: 'invite',
      userId,
      error: err?.message ?? String(err),
    });
  }
  await releaseInviteSlot(linkId);
}

// ── Public routes (before auth middleware) ────────────────

export const inviteLinkPublicRoutes = new Hono();

// GET /verify/:token — validate a token and return org info
inviteLinkPublicRoutes.get('/verify/:token', async (c) => {
  const result = await validateToken(c.req.param('token'));
  if ('error' in result) return c.json({ error: result.error }, result.status);

  let organizationName = 'the team';
  try {
    const org = await orgApi().getFullOrganization({
      query: { organizationId: result.link.organizationId },
    });
    if (org) organizationName = org.name || organizationName;
  } catch {
    // Ignore — will use fallback name
  }

  return c.json({
    valid: true,
    role: result.link.role,
    organizationName,
    organizationId: result.link.organizationId,
  });
});

const REGISTER_FIELDS = 'Token, username, and password are required';

const registerViaInviteBody = z.object({
  token: requiredText(REGISTER_FIELDS),
  username: requiredText(REGISTER_FIELDS),
  // A password that is not text gets the policy's own message for a missing one.
  password: z
    .string({ error: ({ input }) => (input == null ? REGISTER_FIELDS : 'Password is required') })
    .min(1, REGISTER_FIELDS),
  displayName: optionalField(z.string()),
});

// POST /register — register a new user via invite token
inviteLinkPublicRoutes.post('/register', async (c) => {
  const parsed = await parseJsonBody(c, registerViaInviteBody);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const body = parsed.value;

  // Enforce shared password strength policy (Security M5).
  const strength = validatePasswordStrength(body.password);
  if (!strength.ok) {
    return c.json({ error: strength.reason }, 400);
  }

  const result = await validateToken(body.token);
  if ('error' in result) return c.json({ error: result.error }, result.status);

  const { link } = result;

  // Security H10: reserve the slot BEFORE creating the user. This is an
  // atomic conditional UPDATE so two concurrent callers cannot both pass
  // the pre-check and then each increment — the database enforces the
  // `max_uses` ceiling.
  const reserved = await reserveInviteSlot(link.id);
  if (!reserved) {
    log.info('Invite link exhausted at reservation time', {
      namespace: 'invite',
      linkId: link.id,
      orgId: link.organizationId,
    });
    return c.json({ error: 'This invite link has reached its maximum uses' }, 410);
  }

  // Tracks whether the reserved slot has been consumed by a real member.
  // Until the user has joined the org, any failure releases the slot (and the
  // account, once created); afterwards (sign-in) the user is real and stays.
  let slotConsumed = false;

  try {
    // 1. Create the user via admin API (bypasses disableSignUp)
    const email = `${body.username}@invite.local`;
    // SAFETY: the admin plugin (lib/auth.ts) adds `createUser` to auth.api and accepts
    // `data` for additional user fields such as `username`; its inferred types lack both.
    const createResult = await (auth.api as any).createUser({
      body: {
        email,
        password: body.password,
        name: body.displayName || body.username,
        role: 'user',
        data: { username: body.username },
      },
    } as any);

    const user = createResult?.user;
    if (!user) {
      await releaseInviteSlot(link.id);
      return c.json({ error: 'Failed to create account' }, 500);
    }

    // 2. Add the user to the org. Without the membership the registration is
    // useless, so a failure undoes it instead of answering 200 (issue #189).
    try {
      await addUserToOrg(user.id, link.organizationId, link.role);
    } catch (orgErr: any) {
      log.error('Failed to add user to org during invite registration', {
        namespace: 'invite',
        orgId: link.organizationId,
        linkId: link.id,
        error: orgErr?.message ?? String(orgErr),
      });
      await rollBackRegistration(user.id, link.id);
      return c.json({ error: 'Failed to join the organization' }, 500);
    }
    slotConsumed = true;

    // 3. Sign the user in — returns Set-Cookie headers
    const signInResponse = await orgApi().signInUsername({
      body: { username: body.username, password: body.password },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    const activeOrgCookies = await setActiveOrg(
      link.organizationId,
      sessionHeadersFrom(signInResponse.headers),
    );

    audit({
      action: 'user.create',
      actorId: null,
      detail: `User "${body.username}" registered via invite link`,
      meta: { orgId: link.organizationId, userId: user.id },
    });
    audit({
      action: 'invite.accept',
      actorId: user.id,
      detail: `Joined org via invite link`,
      meta: { orgId: link.organizationId },
    });

    log.info('User registered and joined via invite link', {
      namespace: 'invite',
      orgId: link.organizationId,
      userId: user.id,
      username: body.username,
    });

    // 5. Forward the sign-in response (contains session cookies)
    const responseHeaders = new Headers({ 'Content-Type': 'application/json' });
    // The active-org cookies come last so they replace the sign-in's session cache.
    for (const cookie of [...setCookiesOf(signInResponse.headers), ...activeOrgCookies]) {
      responseHeaders.append('Set-Cookie', cookie);
    }

    return new Response(
      JSON.stringify({
        ok: true,
        user: {
          id: user.id,
          username: body.username,
          displayName: body.displayName || body.username,
        },
        organizationId: link.organizationId,
      }),
      { status: 200, headers: responseHeaders },
    );
  } catch (err: any) {
    log.error('Failed to register via invite link', { namespace: 'invite', error: err?.message });
    if (!slotConsumed) await releaseInviteSlot(link.id);
    // Return generic error to prevent user enumeration
    return c.json({ error: 'Registration failed. The username may already be taken.' }, 400);
  }
});

// ── Protected routes (after auth middleware) ─────────────

export const inviteLinkRoutes = new Hono<ServerEnv>();

/** Org roles an invite link may grant — further capped at the creator's own role. */
const INVITE_LINK_ROLES = [
  'viewer',
  'member',
  'admin',
  'owner',
] as const satisfies readonly OrgRole[];

const createInviteLinkSchema = z
  .object({
    role: z.enum(INVITE_LINK_ROLES).optional(),
    expiresInDays: z.number().positive().optional(),
    maxUses: z.number().int().positive().optional(),
  })
  .strict();

/**
 * Security M4: invite links are bearer credentials for joining the org, so
 * creating, listing (exposes tokens) and revoking them takes the same bar as
 * Better Auth's `invitation:create` — org `admin` or `owner`. Resolved from the
 * `member` table for the active org, so it never passes on a missing org
 * (unlike `requirePermission`, which skips when there is no active org).
 */
async function resolveInviteManager(
  c: Context<ServerEnv>,
): Promise<{ orgId: string; userId: string; role: Role } | Response> {
  const orgId = c.get('organizationId');
  if (!orgId) return c.json({ error: 'No active organization' }, 400);
  const userId = c.get('userId');
  const role = await authorizer.effectiveRole(userId, 'org', orgId);
  if (role === null || !roleAtLeast(role, 'admin')) {
    audit({
      action: 'authz.cross_tenant_refused',
      actorId: userId,
      detail: 'invite-link management refused — caller is not an org admin',
      meta: { orgId, role, path: new URL(c.req.url).pathname, method: c.req.method },
    });
    return c.json({ error: 'Forbidden: invitation:create permission required' }, 403);
  }
  return { orgId, userId, role };
}

// POST / — create an invite link for the active org
inviteLinkRoutes.post('/', async (c) => {
  const manager = await resolveInviteManager(c);
  if (manager instanceof Response) return manager;
  const { orgId, userId } = manager;

  const parsed = await parseJsonBody(c, createInviteLinkSchema);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const body = parsed.value;

  const role = body.role ?? 'member';
  // A link can never grant more than the creator holds.
  if (!mayGrant(manager.role, role)) {
    return c.json({ error: `Cannot create an invite link with role "${role}"` }, 403);
  }
  const token = randomBytes(24).toString('base64url');
  const now = new Date().toISOString();
  const expiresAt = body.expiresInDays
    ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    : null;

  const link = {
    id: nanoid(),
    organizationId: orgId,
    ...storeToken(token),
    role,
    createdBy: userId,
    expiresAt,
    maxUses: body.maxUses != null ? String(body.maxUses) : null,
    useCount: '0',
    revoked: '0',
    createdAt: now,
  };

  await db.insert(inviteLinks).values(link);

  audit({
    action: 'invite.create',
    actorId: userId,
    detail: `Created invite link for org`,
    meta: { orgId, role, expiresAt: link.expiresAt },
  });
  log.info('Invite link created', { namespace: 'invite', orgId, role });

  return c.json({
    id: link.id,
    token,
    role: link.role,
    expiresAt: link.expiresAt,
    maxUses: parseNum(link.maxUses),
    useCount: 0,
    createdAt: link.createdAt,
  });
});

// GET / — list invite links for the active org
inviteLinkRoutes.get('/', async (c) => {
  const manager = await resolveInviteManager(c);
  if (manager instanceof Response) return manager;
  const { orgId } = manager;

  const links = await db
    .select()
    .from(inviteLinks)
    .where(and(eq(inviteLinks.organizationId, orgId), eq(inviteLinks.revoked, '0')));

  return c.json(
    links.map((l) => ({
      id: l.id,
      // The token grants the link's role: only a member who may grant it sees it.
      token: mayGrant(manager.role, l.role) ? readStoredToken(l) : null,
      role: l.role,
      expiresAt: l.expiresAt,
      maxUses: parseNum(l.maxUses),
      useCount: parseNum(l.useCount) ?? 0,
      createdAt: l.createdAt,
    })),
  );
});

// DELETE /:id — revoke an invite link
inviteLinkRoutes.delete('/:id', async (c) => {
  const manager = await resolveInviteManager(c);
  if (manager instanceof Response) return manager;
  const { orgId, userId } = manager;
  const linkId = c.req.param('id');
  await db
    .update(inviteLinks)
    .set({ revoked: '1' })
    .where(and(eq(inviteLinks.id, linkId), eq(inviteLinks.organizationId, orgId)));

  audit({
    action: 'invite.revoke',
    actorId: userId,
    detail: `Revoked invite link`,
    meta: { linkId, orgId },
  });

  return c.json({ ok: true });
});

const acceptInviteBody = z.object({ token: requiredText('Token is required') });

// POST /accept — accept an invite link (user is already authenticated)
inviteLinkRoutes.post('/accept', async (c) => {
  const userId = c.get('userId');
  const parsed = await parseJsonBody(c, acceptInviteBody);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);

  const result = await validateToken(parsed.value.token);
  if ('error' in result) return c.json({ error: result.error }, result.status);

  const { link } = result;

  // Security H10: reserve the slot atomically before adding the user to
  // the org so concurrent acceptances cannot exceed `max_uses`.
  const reserved = await reserveInviteSlot(link.id);
  if (!reserved) {
    log.info('Invite link exhausted at reservation time', {
      namespace: 'invite',
      linkId: link.id,
      orgId: link.organizationId,
      userId,
    });
    return c.json({ error: 'This invite link has reached its maximum uses' }, 410);
  }

  try {
    // Read the caller's row directly: Better Auth's `admin.listUsers` needs an
    // admin session, so for anyone else it threw and every accept failed with
    // 500 (issue #234, hidden by the auth mock).
    const [user] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.id, userId));
    if (!user) {
      await releaseInviteSlot(link.id);
      return c.json({ error: 'User not found' }, 404);
    }

    await addUserToOrg(userId, link.organizationId, link.role);
    appendSetCookies(c, await setActiveOrg(link.organizationId, c.req.raw.headers));

    // Slot was already reserved atomically above (see H10).

    log.info('Invite link accepted', {
      namespace: 'invite',
      orgId: link.organizationId,
      userId,
    });

    return c.json({ ok: true, organizationId: link.organizationId });
  } catch (err: any) {
    log.error('Failed to accept invite link', { namespace: 'invite', error: err?.message });
    // Release the slot — the user did not actually join (either the join
    // threw, or they were already a member and the reservation was a no-op).
    await releaseInviteSlot(link.id);
    if (err?.message?.includes('already') || err?.body?.message?.includes('already')) {
      return c.json({ ok: true, organizationId: link.organizationId, alreadyMember: true });
    }
    return c.json({ error: err?.message || 'Failed to join organization' }, 500);
  }
});
