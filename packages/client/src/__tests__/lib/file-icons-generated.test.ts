import { describe, expect, test } from 'bun:test';
import { readFile } from 'fs/promises';

import fullIconSet from '@iconify-json/vscode-icons/icons.json';

import {
  FILE_ICONS_GENERATED,
  FILE_ICONS_SOURCE,
  buildFileIconSubset,
  fileIconNamesIn,
} from '../../../scripts/generate-file-icons';

describe('file icon subset', () => {
  test('the generated file holds exactly the icons file-icons.tsx names', async () => {
    const source = await readFile(FILE_ICONS_SOURCE, 'utf8');
    const generated = JSON.parse(await readFile(FILE_ICONS_GENERATED, 'utf8'));

    // Out of date: run `bun run generate:file-icons` in packages/client.
    expect(generated).toEqual(buildFileIconSubset(source, fullIconSet));
    expect(Object.keys(generated.icons)).toEqual(fileIconNamesIn(source));
  });

  test('a name the set does not have is refused', () => {
    expect(() => buildFileIconSubset(`'vscode-icons:no-such-icon'`, fullIconSet)).toThrow(
      'no-such-icon',
    );
  });

  test('an alias is written as the icon it points to', () => {
    const full = {
      prefix: 'vscode-icons',
      icons: { real: { body: '<path/>' } },
      aliases: { other: { parent: 'real' } },
      width: 32,
      height: 32,
    };

    expect(buildFileIconSubset(`'vscode-icons:other'`, full).icons).toEqual({
      other: { body: '<path/>' },
    });
  });
});
