import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';
import { sep } from 'node:path';

/** The part of a `Dirent` the skills scan reads. */
interface DirEntry {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isFile?(): boolean;
}

// Mock fs so removeSkill's filesystem calls are observable and never touch disk.
const { rmSync, unlinkSync, existsSync, readFileSync, readdirSync, writeFileSync } = (() => ({
  rmSync: vi.fn(),
  unlinkSync: vi.fn(),
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => '{}'),
  readdirSync: vi.fn<(path?: string) => DirEntry[]>(() => []),
  writeFileSync: vi.fn(),
}))();

const actualFs = { ...(await import('fs')) };
mock.module('fs', () => {
  const actual = actualFs;
  return {
    ...actual,
    rmSync,
    unlinkSync,
    existsSync,
    readFileSync,
    readdirSync,
    writeFileSync,
  };
});

import {
  listCodexSkillResources,
  listProjectCommands,
  removeSkill,
} from '../../services/skills-service.js';

/** The service joins paths with the platform's separator; match them in '/' form. */
function posix(path?: string): string {
  return String(path).replaceAll(sep, '/');
}

describe('listProjectCommands', () => {
  beforeEach(() => {
    rmSync.mockClear();
    unlinkSync.mockClear();
    existsSync.mockReset();
    readFileSync.mockReset();
    readdirSync.mockReset();
    existsSync.mockReturnValue(false);
    readFileSync.mockReturnValue('');
    readdirSync.mockReturnValue([]);
  });

  test('exposes nested .claude/commands using Claude namespace syntax', () => {
    existsSync.mockReturnValue(true);
    readdirSync.mockImplementation((path?: string) => {
      if (posix(path).endsWith('/.claude/commands')) {
        return [
          {
            name: 'opsx',
            isDirectory: () => true,
            isSymbolicLink: () => false,
            isFile: () => false,
          },
          {
            name: 'plain.md',
            isDirectory: () => false,
            isSymbolicLink: () => false,
            isFile: () => true,
          },
        ];
      }
      if (posix(path).endsWith('/.claude/commands/opsx')) {
        return [
          {
            name: 'apply.md',
            isDirectory: () => false,
            isSymbolicLink: () => false,
            isFile: () => true,
          },
        ];
      }
      return [];
    });
    readFileSync.mockImplementation((path?: string) => {
      if (posix(path).endsWith('/apply.md')) {
        return '---\ndescription: Apply change\nthread-mode: worktree\n---\n';
      }
      return '';
    });

    expect(listProjectCommands('/project')).toEqual([
      {
        name: 'opsx:apply',
        description: 'Apply change',
        source: 'project',
        scope: 'project',
        threadMode: 'worktree',
      },
      {
        name: 'plain',
        description: '',
        source: 'project',
        scope: 'project',
        threadMode: undefined,
      },
    ]);
  });
});

describe('listCodexSkillResources', () => {
  beforeEach(() => {
    existsSync.mockReset();
    readFileSync.mockReset();
    readdirSync.mockReset();
    readFileSync.mockReturnValue('');
    readdirSync.mockReturnValue([]);
  });

  test('recursively finds Codex skills under ~/.codex/skills/.system/<skill>/SKILL.md', () => {
    // Codex nests built-in skills one level deeper (under `.system/`).
    existsSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.codex/skills')) return true; // root exists
      if (s.endsWith('/.system/imagegen/SKILL.md')) return true; // skill manifest
      return false; // no SKILL.md at intermediate dirs
    });
    readdirSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.codex/skills')) {
        return [{ name: '.system', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      if (s.endsWith('/.codex/skills/.system')) {
        return [{ name: 'imagegen', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      return [];
    });
    readFileSync.mockImplementation((p?: string) => {
      if (posix(p).endsWith('/imagegen/SKILL.md')) {
        return '---\nname: imagegen\ndescription: Generate images\n---\n';
      }
      return '';
    });

    const resources = listCodexSkillResources();
    expect(resources).toHaveLength(1);
    expect(resources[0]).toMatchObject({
      kind: 'skill',
      name: 'imagegen',
      description: 'Generate images',
      origin: 'codex-global',
      compatibleProviders: ['codex'],
      scope: 'global',
    });
  });

  test('deduplicates skills present in both ~/.codex/skills and ~/.agents/skills', () => {
    existsSync.mockImplementation((p?: string) => {
      const s = posix(p);
      return (
        s.endsWith('/.codex/skills') ||
        s.endsWith('/.agents/skills') ||
        s.endsWith('/.codex/skills/use-railway/SKILL.md') ||
        s.endsWith('/.agents/skills/use-railway/SKILL.md')
      );
    });
    readdirSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.codex/skills') || s.endsWith('/.agents/skills')) {
        return [{ name: 'use-railway', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      return [];
    });
    readFileSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.codex/skills/use-railway/SKILL.md')) {
        return '---\nname: use-railway\ndescription: From codex\n---\n';
      }
      if (s.endsWith('/.agents/skills/use-railway/SKILL.md')) {
        return '---\nname: use-railway\ndescription: From agents\n---\n';
      }
      return '';
    });

    const resources = listCodexSkillResources();
    expect(resources).toHaveLength(1);
    expect(resources[0]).toMatchObject({
      name: 'use-railway',
      description: 'From codex',
      origin: 'codex-global',
    });
  });

  test('returns [] when ~/.codex/skills does not exist', () => {
    existsSync.mockReturnValue(false);
    expect(listCodexSkillResources()).toEqual([]);
  });

  test('also scans ~/.agents/skills for Codex user skills', () => {
    existsSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.agents/skills')) return true;
      if (s.endsWith('/react-doctor/SKILL.md')) return true;
      return false;
    });
    readdirSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.agents/skills')) {
        return [{ name: 'react-doctor', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      return [];
    });
    readFileSync.mockImplementation((p?: string) =>
      posix(p).endsWith('/react-doctor/SKILL.md')
        ? '---\nname: react-doctor\ndescription: Scan React codebases\n---\n'
        : '',
    );

    const resources = listCodexSkillResources();
    expect(resources.find((r) => r.name === 'react-doctor')).toMatchObject({
      kind: 'skill',
      description: 'Scan React codebases',
      origin: 'codex-global',
      scope: 'global',
      compatibleProviders: ['codex'],
    });
  });

  test('also scans {project}/.codex/skills (project-scoped Codex skills)', () => {
    existsSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s.endsWith('/.codex/skills')) return true; // both home and project roots
      if (s.endsWith('/proj-skill/SKILL.md')) return true;
      return false;
    });
    readdirSync.mockImplementation((p?: string) => {
      const s = posix(p);
      // Only the project root has a skill; home root is empty.
      if (s === '/repo/.codex/skills') {
        return [{ name: 'proj-skill', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      return [];
    });
    readFileSync.mockImplementation((p?: string) =>
      posix(p).endsWith('/proj-skill/SKILL.md')
        ? '---\nname: proj-skill\ndescription: Project Codex skill\n---\n'
        : '',
    );

    const resources = listCodexSkillResources('/repo');
    const proj = resources.find((r) => r.name === 'proj-skill');
    expect(proj).toMatchObject({
      kind: 'skill',
      origin: 'codex-project',
      scope: 'project',
      compatibleProviders: ['codex'],
    });
  });

  test('also scans {project}/.agents/skills (project-scoped Codex skills)', () => {
    existsSync.mockImplementation((p?: string) => {
      const s = posix(p);
      if (s === '/repo/.agents/skills') return true;
      if (s.endsWith('/repo-skill/SKILL.md')) return true;
      return false;
    });
    readdirSync.mockImplementation((p?: string) => {
      if (posix(p) === '/repo/.agents/skills') {
        return [{ name: 'repo-skill', isDirectory: () => true, isSymbolicLink: () => false }];
      }
      return [];
    });
    readFileSync.mockImplementation((p?: string) =>
      posix(p).endsWith('/repo-skill/SKILL.md')
        ? '---\nname: repo-skill\ndescription: Repo Codex skill\n---\n'
        : '',
    );

    const resources = listCodexSkillResources('/repo');
    expect(resources.find((r) => r.name === 'repo-skill')).toMatchObject({
      kind: 'skill',
      description: 'Repo Codex skill',
      origin: 'codex-project',
      scope: 'project',
      compatibleProviders: ['codex'],
    });
  });
});

describe('removeSkill — path-traversal guard (Security)', () => {
  beforeEach(() => {
    rmSync.mockClear();
    unlinkSync.mockClear();
    existsSync.mockReset();
    existsSync.mockReturnValue(false);
  });

  test.each([
    '../../../.funny/encryption.key',
    '..',
    '../etc',
    'foo/bar',
    'foo\\bar',
    '.ssh',
    'a/../../b',
    '',
  ])('rejects traversal/invalid name %j without any fs deletion', (name) => {
    removeSkill(name);
    expect(rmSync).not.toHaveBeenCalled();
    expect(unlinkSync).not.toHaveBeenCalled();
    // The guard returns before even probing the filesystem.
    expect(existsSync).not.toHaveBeenCalled();
  });

  test('allows a well-formed skill name through to the fs layer', () => {
    removeSkill('my-skill_1');
    // existsSync is consulted for the skill dir / symlink once the name passes.
    expect(existsSync).toHaveBeenCalled();
  });
});
