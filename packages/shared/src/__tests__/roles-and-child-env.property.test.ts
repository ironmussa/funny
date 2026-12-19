import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  isRole,
  maxRole,
  orgRoleToRole,
  rank,
  roleAtLeast,
  roleCan,
  ROLES_ASCENDING,
  roleToOrgRole,
  roleToThreadLevel,
  threadLevelToRole,
  type Capability,
  type OrgRole,
  type Role,
  type ThreadShareLevel,
} from '../auth/roles.js';
import {
  buildChildEnv,
  isSensitiveEnvVar,
  scrubSensitiveEnv,
  SENSITIVE_ENV_VARS,
} from '../lib/child-env.js';

const roleArb = fc.constantFrom<Role>(...ROLES_ASCENDING);
const capabilityArb = fc.constantFrom<Capability>('view', 'comment', 'steer', 'manage', 'delete');
const threadLevelArb = fc.constantFrom<ThreadShareLevel>('view', 'comment', 'steer');
const orgRoleArb = fc.constantFrom<OrgRole>('owner', 'admin', 'member', 'viewer');

describe('auth/roles lattice properties', () => {
  test('roleAtLeast forms a total order and maxRole is a commutative, associative, idempotent lattice join', () => {
    fc.assert(
      fc.property(roleArb, roleArb, roleArb, (a, b, c) => {
        // Reflexive
        expect(roleAtLeast(a, a)).toBe(true);
        // Antisymmetric
        if (roleAtLeast(a, b) && roleAtLeast(b, a)) expect(a).toBe(b);
        // Transitive
        if (roleAtLeast(a, b) && roleAtLeast(b, c)) expect(roleAtLeast(a, c)).toBe(true);
        // Totality
        expect(roleAtLeast(a, b) || roleAtLeast(b, a)).toBe(true);

        // Lattice join axioms for maxRole
        expect(maxRole(a, a)).toBe(a);
        expect(maxRole(a, b)).toBe(maxRole(b, a));
        expect(maxRole(maxRole(a, b), c)).toBe(maxRole(a, maxRole(b, c)));
        expect(rank(maxRole(a, b))).toBe(Math.max(rank(a), rank(b)));
        // Bounds: viewer is bottom, owner is top
        expect(maxRole(a, 'viewer')).toBe(a);
        expect(maxRole(a, 'owner')).toBe('owner');
      }),
    );
  });

  test('capabilities are monotonic along the role lattice', () => {
    fc.assert(
      fc.property(roleArb, roleArb, capabilityArb, (a, b, cap) => {
        if (roleAtLeast(a, b) && roleCan(b, cap)) {
          expect(roleCan(a, cap)).toBe(true);
        }
      }),
    );
  });

  test('thread share levels and org roles round-trip cleanly through canonical roles', () => {
    fc.assert(
      fc.property(threadLevelArb, (level) => {
        expect(roleToThreadLevel(threadLevelToRole(level))).toBe(level);
      }),
    );
    fc.assert(
      fc.property(orgRoleArb, (orgRole) => {
        expect(roleToOrgRole(orgRoleToRole(orgRole))).toBe(orgRole);
      }),
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 32 }), (raw) => {
        expect(isRole(raw)).toBe((ROLES_ASCENDING as readonly string[]).includes(raw));
      }),
    );
  });
});

describe('lib/child-env scrubbing properties', () => {
  const safeKeyArb = fc
    .stringMatching(/^[A-Z][A-Z0-9_]{0,16}$/)
    .filter((k) => !isSensitiveEnvVar(k));

  test('scrubSensitiveEnv removes all sensitive vars in any case, preserves safe vars, and is idempotent', () => {
    const sensitiveSubsetArb = fc.array(
      fc.tuple(fc.constantFrom(...SENSITIVE_ENV_VARS), fc.boolean(), fc.string({ maxLength: 24 })),
      { maxLength: 8 },
    );
    const safeEnvArb = fc.dictionary(safeKeyArb, fc.string({ maxLength: 24 }), { maxKeys: 8 });

    fc.assert(
      fc.property(sensitiveSubsetArb, safeEnvArb, (sensitiveEntries, safeEnv) => {
        const input: Record<string, string | undefined> = { ...safeEnv };
        for (const [name, lower, val] of sensitiveEntries) {
          input[lower ? name.toLowerCase() : name] = val;
        }

        const scrubbed = scrubSensitiveEnv(input);
        for (const key of Object.keys(scrubbed)) {
          expect(isSensitiveEnvVar(key)).toBe(false);
        }
        for (const [k, v] of Object.entries(safeEnv)) {
          expect(scrubbed[k]).toBe(v);
        }
        expect(scrubSensitiveEnv(scrubbed)).toEqual(scrubbed);
      }),
    );
  });

  test('buildChildEnv never leaks sensitive vars from base while preserving explicit extra overrides', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SENSITIVE_ENV_VARS),
        safeKeyArb,
        fc.string({ minLength: 1, maxLength: 24 }),
        fc.string({ minLength: 1, maxLength: 24 }),
        (secretKey, extraKey, secretVal, extraVal) => {
          const out = buildChildEnv({ [extraKey]: extraVal }, { [secretKey]: secretVal });
          expect(out[secretKey]).toBeUndefined();
          expect(out[extraKey]).toBe(extraVal);
        },
      ),
    );
  });
});
