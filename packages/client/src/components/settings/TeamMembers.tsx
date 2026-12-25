import type { TeamRole } from '@funny/shared';
import { Copy, Check, Link, MailWarning, Send, Trash2, UserMinus, X } from 'lucide-react';
import { useState, useEffect, useCallback, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SettingsSection } from '@/components/settings/SettingRow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { api } from '@/lib/api';
import { authClient } from '@/lib/auth-client';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useAuthStore } from '@/stores/auth-store';

interface Member {
  id: string;
  userId: string;
  role: TeamRole;
  user: { name: string; email: string };
  createdAt: string;
}

const ROLE_OPTIONS: { value: TeamRole; label: string }[] = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
  { value: 'viewer', label: 'Viewer' },
];

const ROLE_COLORS: Record<TeamRole, string> = {
  owner: 'bg-status-warning/15 text-status-warning',
  admin: 'bg-status-info/15 text-status-info',
  member: 'bg-status-success/15 text-status-success',
  viewer: 'bg-muted text-muted-foreground',
};

/** Better Auth org plugin only supports these roles for invitations */
type InviteRole = 'admin' | 'owner' | 'member';

interface PendingInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
}

const INVITE_ROLES: { value: InviteRole; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
];

interface InviteLink {
  id: string;
  /** Null when the link grants more than the member's own role. */
  token: string | null;
  role: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  createdAt: string;
}

/** Loads the organization's members, pending invitations, invite links and SMTP state. */
function useTeamMembersData() {
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);

  // Invitation state
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);

  // SMTP config state
  const [smtpConfigured, setSmtpConfigured] = useState<boolean | null>(null);

  // Invite link state
  const [inviteLinks, setInviteLinks] = useState<InviteLink[]>([]);

  // The loaders set state from their promise callbacks, so the mount effect
  // below only starts the requests.
  const loadMembers = useCallback(
    () =>
      authClient.organization
        .listMembers()
        .then(
          (res) => {
            if (res.data) {
              // SAFETY: listMembers returns the org plugin's member rows, which carry every Member
              // field; their role is one of the plugin's configured roles (owner, admin, member,
              // viewer), which are the TeamRole values. createdAt may arrive as a Date but is not read.
              // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- source and target types do not overlap, so TS needs the unknown step
              setMembers(res.data as unknown as Member[]);
            }
          },
          (err) => console.error('[TeamMembers] Failed to load members:', err),
        )
        .finally(() => setLoading(false)),
    [],
  );

  const loadInvitations = useCallback(
    () =>
      authClient.organization.listInvitations().then(
        (res) => {
          if (res.data) {
            setInvitations(
              // SAFETY: listInvitations returns the org plugin's invitation rows, which carry every
              // PendingInvitation field; expiresAt may be a Date, and it is only passed to new Date().
              // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- source and target types do not overlap, so TS needs the unknown step
              (res.data as unknown as PendingInvitation[]).filter((i) => i.status === 'pending'),
            );
          }
        },
        (err) => console.error('[TeamMembers] Failed to load invitations:', err),
      ),
    [],
  );

  const loadInviteLinks = useCallback(
    () =>
      api.listInviteLinks().then((result) => {
        if (result.isOk()) setInviteLinks(result.value);
      }),
    [],
  );

  const checkSmtpConfig = useCallback(
    () =>
      api
        .getSmtpSettings()
        .then((result) => setSmtpConfigured(result.isOk() ? result.value.configured : false)),
    [],
  );

  useEffect(() => {
    loadMembers();
    loadInvitations();
    loadInviteLinks();
    checkSmtpConfig();
  }, [loadMembers, loadInvitations, loadInviteLinks, checkSmtpConfig]);

  return {
    members,
    setMembers,
    loading,
    invitations,
    setInvitations,
    loadInvitations,
    smtpConfigured,
    inviteLinks,
    setInviteLinks,
  };
}

export function TeamMembers() {
  const {
    members,
    setMembers,
    loading,
    invitations,
    setInvitations,
    loadInvitations,
    smtpConfigured,
    inviteLinks,
    setInviteLinks,
  } = useTeamMembersData();
  const [removeConfirm, setRemoveConfirm] = useState<Member | null>(null);

  const handleRoleChange = useCallback(
    async (memberId: string, newRole: TeamRole) => {
      try {
        await authClient.organization.updateMemberRole({
          memberId,
          role: newRole,
        });
        setMembers((prev) => prev.map((m) => (m.id === memberId ? { ...m, role: newRole } : m)));
        toast.success('Role updated');
      } catch (err: any) {
        toast.error(err.message || 'Failed to update role');
      }
    },
    [setMembers],
  );

  const handleRemove = useCallback(async () => {
    if (!removeConfirm) return;
    try {
      await authClient.organization.removeMember({
        memberIdOrEmail: removeConfirm.userId,
      });
      setMembers((prev) => prev.filter((m) => m.id !== removeConfirm.id));
      toast.success('Member removed');
    } catch (err: any) {
      toast.error(err.message || 'Failed to remove member');
    }
    setRemoveConfirm(null);
  }, [removeConfirm, setMembers]);

  const handleCancelInvitation = useCallback(
    async (invitationId: string) => {
      try {
        await authClient.organization.cancelInvitation({ invitationId });
        setInvitations((prev) => prev.filter((i) => i.id !== invitationId));
        toast.success('Invitation cancelled');
      } catch (err: any) {
        toast.error(err.message || 'Failed to cancel invitation');
      }
    },
    [setInvitations],
  );

  if (loading) {
    return <LoadingState padding="lg" fill={false} label="Loading members…" />;
  }

  return (
    <>
      <InviteMemberSection smtpConfigured={smtpConfigured} onInvited={loadInvitations} />

      <InviteLinkSection inviteLinks={inviteLinks} setInviteLinks={setInviteLinks} />

      <MembersSection
        members={members}
        onRoleChange={handleRoleChange}
        onRemove={setRemoveConfirm}
      />

      <PendingInvitationsSection
        invitations={invitations}
        onCancelInvitation={handleCancelInvitation}
      />

      <ConfirmDialog
        open={!!removeConfirm}
        onOpenChange={(open) => {
          if (!open) setRemoveConfirm(null);
        }}
        title="Remove Member"
        description={`Remove ${removeConfirm?.user.name} from this organization? They will lose access to all team projects.`}
        cancelLabel="Cancel"
        confirmLabel="Remove"
        onCancel={() => setRemoveConfirm(null)}
        onConfirm={handleRemove}
      />
    </>
  );
}

function InviteMemberSection({
  smtpConfigured,
  onInvited,
}: {
  smtpConfigured: boolean | null;
  onInvited: () => Promise<void>;
}) {
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('member');
  const [sending, setSending] = useState(false);

  const handleInvite = useCallback(async () => {
    if (!inviteEmail.trim()) return;
    await whilePending(setSending, async () => {
      try {
        await authClient.organization.inviteMember({
          email: inviteEmail.trim(),
          role: inviteRole,
        });
        toast.success(`Invitation sent to ${inviteEmail.trim()}`);
        setInviteEmail('');
        await onInvited();
      } catch (err: any) {
        toast.error(err.message || 'Failed to send invitation');
      }
    });
  }, [inviteEmail, inviteRole, onInvited]);

  return (
    <>
      {/* Invite form */}
      <SettingsSection settingId="team-members.invite">Invite Member</SettingsSection>
      <div className="settings-card">
        <div className="px-4 py-3.5">
          {smtpConfigured === false && (
            <div
              className="border-status-warning/30 bg-status-warning/10 text-status-warning mb-3 flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
              data-testid="team-invite-smtp-warning"
            >
              <MailWarning className="icon-sm mt-0.5 shrink-0" />
              <span>
                Email is not configured. Configure SMTP in <strong>Settings &gt; Email</strong> to
                send invitations, or use an invite link below.
              </span>
            </div>
          )}
          <p className="text-muted-foreground mb-3 text-sm">
            Send an invitation to join this organization.
          </p>
          <div className="flex items-center gap-2">
            <Input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="user@example.com"
              className="flex-1"
              disabled={smtpConfigured === false}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && smtpConfigured) handleInvite();
              }}
              data-testid="team-invite-email"
            />
            <Select
              value={inviteRole}
              // SAFETY: the items are rendered from INVITE_ROLES, whose values are InviteRole.
              onValueChange={(v) => setInviteRole(v as InviteRole)}
              disabled={smtpConfigured === false}
            >
              <SelectTrigger className="w-[100px]" data-testid="team-invite-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INVITE_ROLES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              onClick={handleInvite}
              disabled={!inviteEmail.trim() || sending || smtpConfigured === false}
              data-testid="team-invite-send"
            >
              <Send className="icon-sm mr-1.5" />
              Invite
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

function InviteLinkSection({
  inviteLinks,
  setInviteLinks,
}: {
  inviteLinks: InviteLink[];
  setInviteLinks: Dispatch<SetStateAction<InviteLink[]>>;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const [linkRole, setLinkRole] = useState<InviteRole>('member');
  const [creatingLink, setCreatingLink] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCreateLink = useCallback(async () => {
    await whilePending(setCreatingLink, async () => {
      try {
        const result = await api.createInviteLink({ role: linkRole, expiresInDays: 7 });
        if (result.isOk()) {
          setInviteLinks((prev) => [result.value, ...prev]);
          toast.success('Invite link created');
        } else {
          toast.error('Failed to create invite link');
        }
      } catch {
        toast.error('Failed to create invite link');
      }
    });
  }, [linkRole, setInviteLinks]);

  const handleRevokeLink = useCallback(
    async (linkId: string) => {
      const result = await api.revokeInviteLink(linkId);
      if (result.isOk()) {
        setInviteLinks((prev) => prev.filter((l) => l.id !== linkId));
        toast.success('Invite link revoked');
      } else {
        toast.error('Failed to revoke invite link');
      }
    },
    [setInviteLinks],
  );

  const handleCopyLink = useCallback((link: InviteLink) => {
    const url = `${window.location.origin}/invite/${link.token}`;
    navigator.clipboard.writeText(url);
    setCopiedId(link.id);
    toast.success('Link copied to clipboard');
    setTimeout(() => setCopiedId(null), 2000);
  }, []);

  return (
    <>
      {/* Invite link */}
      <SettingsSection settingId="team-members.invite-link">Invite Link</SettingsSection>
      <div className="settings-card">
        <div className="px-4 py-3.5">
          <p className="text-muted-foreground mb-3 text-sm">
            Generate a shareable link to invite people to this organization.
          </p>
          <div className="flex items-center gap-2">
            <Select
              value={linkRole}
              // SAFETY: the items are rendered from INVITE_ROLES, whose values are InviteRole.
              onValueChange={(v) => setLinkRole(v as InviteRole)}
            >
              <SelectTrigger className="w-[100px]" data-testid="team-link-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INVITE_ROLES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              onClick={handleCreateLink}
              disabled={creatingLink}
              data-testid="team-link-create"
            >
              <Link className="icon-sm mr-1.5" />
              Generate Link
            </Button>
          </div>
          {inviteLinks.length > 0 && (
            <div className="mt-3 space-y-2">
              {inviteLinks.map((link) => {
                const isExpired = link.expiresAt && new Date(link.expiresAt).getTime() < now;
                const isMaxed = link.maxUses !== null && link.useCount >= link.maxUses;
                const isActive = !isExpired && !isMaxed;

                return (
                  <div
                    key={link.id}
                    className="border-border/50 flex items-center gap-2 rounded-md border px-3 py-2"
                    data-testid={`team-link-${link.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <code className="text-muted-foreground truncate text-xs">
                          {window.location.origin}/invite/{link.token ?? '…'}
                        </code>
                        <Badge size="xs" variant={isActive ? 'success' : 'error'}>
                          {isExpired ? 'expired' : isMaxed ? 'maxed' : link.role}
                        </Badge>
                      </div>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        {link.useCount} use{link.useCount !== 1 ? 's' : ''}
                        {link.expiresAt &&
                          ` · expires ${new Date(link.expiresAt).toLocaleDateString()}`}
                      </p>
                    </div>
                    <TooltipIconButton
                      size="icon-xs"
                      className="shrink-0"
                      onClick={() => handleCopyLink(link)}
                      disabled={!isActive || !link.token}
                      data-testid={`team-link-copy-${link.id}`}
                      tooltip={t('common.copyLink')}
                    >
                      {copiedId === link.id ? (
                        <Check className="icon-sm text-status-success" />
                      ) : (
                        <Copy className="icon-sm" />
                      )}
                    </TooltipIconButton>
                    <TooltipIconButton
                      variant="muted-destructive"
                      size="icon-xs"
                      className="shrink-0"
                      onClick={() => handleRevokeLink(link.id)}
                      data-testid={`team-link-revoke-${link.id}`}
                      tooltip={t('common.revoke')}
                    >
                      <Trash2 className="icon-sm" />
                    </TooltipIconButton>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function MembersSection({
  members,
  onRoleChange,
  onRemove,
}: {
  members: Member[];
  onRoleChange: (memberId: string, newRole: TeamRole) => void;
  onRemove: (member: Member) => void;
}) {
  const currentUser = useAuthStore((s) => s.user);
  const ownerCount = members.filter((m) => m.role === 'owner').length;

  return (
    <>
      {/* Members list */}
      <SettingsSection settingId="team-members.members">Members ({members.length})</SettingsSection>
      <div className="settings-card">
        {members.map((member) => {
          const isCurrentUser = member.userId === currentUser?.id;
          const isLastOwner = member.role === 'owner' && ownerCount <= 1;

          return (
            <div
              key={member.id}
              className="settings-row"
              data-testid={`team-member-${member.userId}`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-foreground truncate text-sm font-medium">
                    {member.user.name}
                    {isCurrentUser && (
                      <span className="text-muted-foreground ml-1 text-xs">(you)</span>
                    )}
                  </p>
                  <Badge
                    size="xs"
                    variant="secondary"
                    className={cn(
                      // oxlint-disable-next-line shadcn/require-static-classes -- ROLE_COLORS values are static literals
                      ROLE_COLORS[member.role],
                    )}
                    data-testid={`team-member-role-badge-${member.userId}`}
                  >
                    {member.role}
                  </Badge>
                </div>
                <p className="text-muted-foreground text-xs">{member.user.email}</p>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  value={member.role}
                  // SAFETY: the items are rendered from ROLE_OPTIONS, whose values are TeamRole.
                  onValueChange={(v) => onRoleChange(member.id, v as TeamRole)}
                  disabled={isLastOwner && member.role === 'owner'}
                >
                  <SelectTrigger
                    size="xs"
                    className="w-[100px]"
                    data-testid={`team-member-role-select-${member.userId}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ROLE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="muted-destructive"
                  size="icon-xs"
                  onClick={() => onRemove(member)}
                  disabled={isLastOwner}
                  data-testid={`team-member-remove-${member.userId}`}
                >
                  <UserMinus className="icon-base" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function PendingInvitationsSection({
  invitations,
  onCancelInvitation,
}: {
  invitations: PendingInvitation[];
  onCancelInvitation: (invitationId: string) => void;
}) {
  if (invitations.length === 0) return null;
  return (
    <>
      <SettingsSection settingId="team-members.pending">
        Pending Invitations ({invitations.length})
      </SettingsSection>
      <div className="settings-card">
        {invitations.map((inv) => (
          <div key={inv.id} className="settings-row" data-testid={`team-invitation-${inv.id}`}>
            <div className="min-w-0">
              <p className="text-foreground truncate text-sm">{inv.email}</p>
              <p className="text-muted-foreground text-xs">
                Expires {new Date(inv.expiresAt).toLocaleDateString()}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge size="xs" variant="secondary">
                {inv.role}
              </Badge>
              <Button
                variant="muted-destructive"
                size="icon-xs"
                onClick={() => onCancelInvitation(inv.id)}
                data-testid={`team-invitation-cancel-${inv.id}`}
              >
                <X className="icon-sm" />
              </Button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
