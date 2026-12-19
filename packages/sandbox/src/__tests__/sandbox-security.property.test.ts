import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { sameRepository } from '../runner-build.js';
import { runnerEnvFile, scriptCommand } from '../runner-install-script.js';

describe('sandbox runner-install-script properties', () => {
  const validKeyArb = fc.stringMatching(/^[A-Z_][A-Z0-9_]{0,20}$/);
  const validValArb = fc.stringMatching(/^[A-Za-z0-9._:/@%+=,~-]{1,40}$/);

  test('runnerEnvFile accepts valid KEY=VALUE pairs and rejects shell/newline metacharacters', () => {
    fc.assert(
      fc.property(fc.dictionary(validKeyArb, validValArb, { maxKeys: 6 }), (env) => {
        const res = runnerEnvFile(env);
        expect(res.isOk()).toBe(true);
        if (res.isOk()) {
          const lines = res.value ? res.value.split('\n') : [];
          expect(lines).toHaveLength(Object.keys(env).length);
          for (const [k, v] of Object.entries(env)) {
            expect(lines).toContain(`${k}=${v}`);
          }
        }
      }),
    );

    const unsafeCharArb = fc.constantFrom(' ', '\n', '\r', '$', '`', '"', "'", ';', '|', '&', '\\');
    fc.assert(
      fc.property(validKeyArb, validValArb, unsafeCharArb, validValArb, (key, pre, bad, post) => {
        expect(runnerEnvFile({ [key]: `${pre}${bad}${post}` }).isErr()).toBe(true);
      }),
    );
  });

  test('scriptCommand embeds every env key with balanced single-quote escaping', () => {
    fc.assert(
      fc.property(
        validKeyArb,
        fc.string({ maxLength: 40 }).filter((s) => !s.includes('\n')),
        (key, value) => {
          const cmd = scriptCommand('echo ok', { [key]: value });
          const lastLine = cmd.split('\n').at(-1)!;
          expect(lastLine.startsWith(`${key}='`)).toBe(true);
          expect(lastLine.endsWith("' bash /tmp/funny-install-runner.sh")).toBe(true);
        },
      ),
    );
  });
});

describe('sandbox runner-build sameRepository properties', () => {
  const slugArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,14}$/);

  test('sameRepository is equivalent across https, ssh, git@, .git suffix, trailing slash, and case', () => {
    fc.assert(
      fc.property(slugArb, slugArb, (owner, repo) => {
        const forms = [
          `https://github.com/${owner}/${repo}`,
          `https://github.com/${owner}/${repo}.git`,
          `https://github.com/${owner}/${repo}/`,
          `git@github.com:${owner}/${repo}.git`,
          `ssh://git@github.com/${owner}/${repo}.git`,
          `https://GITHUB.COM/${owner.toUpperCase()}/${repo.toUpperCase()}`,
        ];

        for (const a of forms) {
          expect(sameRepository(a, a)).toBe(true);
          for (const b of forms) {
            expect(sameRepository(a, b)).toBe(true);
            expect(sameRepository(b, a)).toBe(true);
          }
        }
      }),
    );
  });
});
