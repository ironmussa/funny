/** The virtual display of a `desktop` sandbox (openspec sandbox-desktop-variants, D2). */
import { describe, expect, test } from 'bun:test';

import {
  DESKTOP_ENV_FILE,
  DESKTOP_INSTALL_SCRIPT,
  DESKTOP_SESSION,
} from '../desktop-install-script.js';
import { RUNNER_INSTALL_SCRIPT, variantInstallScript } from '../runner-install-script.js';

const heredoc = (script: string, open: string, tag: string) => {
  const start = script.indexOf(open) + open.length;
  return script.slice(start, script.indexOf(`\n${tag}\n`, start));
};
const validBash = (script: string) =>
  Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(script) }).exitCode === 0;

describe('the display installer', () => {
  const session = heredoc(DESKTOP_INSTALL_SCRIPT, "<<'SESSION'\n", 'SESSION');

  test('runs only for a variant with a desktop', () => {
    expect(variantInstallScript('desktop')).toBe(DESKTOP_INSTALL_SCRIPT);
    expect(variantInstallScript('base')).toBeUndefined();
    expect(variantInstallScript('android')).toBeUndefined();
  });

  test('both scripts are valid bash', () => {
    expect(validBash(DESKTOP_INSTALL_SCRIPT)).toBe(true);
    expect(validBash(session)).toBe(true);
  });

  test('fails when a package or the display is missing, unlike the optional tools', () => {
    expect(DESKTOP_INSTALL_SCRIPT).toContain('the display packages did not install');
    // The last thing it does is wait for the display, under `set -e`.
    expect(DESKTOP_INSTALL_SCRIPT).toContain('set -euo pipefail');
    expect(DESKTOP_INSTALL_SCRIPT).toContain(`\nsudo ${DESKTOP_SESSION} up\n`);
  });

  test('accessibility is on before the display counts as ready', () => {
    const run = session.slice(session.indexOf('\nrun() {'));
    expect(run.indexOf('Set IsEnabled')).toBeLessThan(run.indexOf('openbox &'));
    expect(run.indexOf('Set ScreenReaderEnabled')).toBeLessThan(run.indexOf('openbox &'));
    expect(session).toContain(
      'ready() { xdpyinfo && switched_on IsEnabled && switched_on ScreenReaderEnabled; }',
    );
  });

  test('with systemd the runner waits for the display and reads its addresses', () => {
    const dropIn = DESKTOP_INSTALL_SCRIPT.slice(
      DESKTOP_INSTALL_SCRIPT.indexOf('funny-runner.service.d/desktop.conf'),
    );
    expect(dropIn).toContain('After=funny-desktop.service');
    expect(dropIn).toContain(`EnvironmentFile=${DESKTOP_ENV_FILE}`);
    expect(dropIn).toContain(`ExecStartPre=${DESKTOP_SESSION} wait`);
  });
});

describe('starting the runner of a desktop sandbox', () => {
  test('the control script starts the display first, and no runner without it', () => {
    const control = heredoc(RUNNER_INSTALL_SCRIPT, "<<'CONTROL'\n", 'CONTROL');
    const display = `if [ "$1" != stop ] && [ -x ${DESKTOP_SESSION} ]; then ${DESKTOP_SESSION} up; fi`;
    expect(control).toContain(
      `set -eu\n# A desktop sandbox: no runner, so no agent, without its display.\n${display}`,
    );
    expect(control.indexOf(display)).toBeLessThan(control.indexOf('exec systemctl'));
  });

  test('without systemd the loop reads the display addresses', () => {
    const loop = heredoc(RUNNER_INSTALL_SCRIPT, '<<LOOP\n', 'LOOP');
    expect(loop).toContain(
      `if [ -f ${DESKTOP_ENV_FILE} ]; then set -a; . ${DESKTOP_ENV_FILE}; set +a; fi`,
    );
  });
});
