// Stands in for `claude`, `codex` and `grok` in the provider account tests. The
// texts follow what Claude Code 2.1.332 and Grok 1.0.122 print; the links and
// codes are made up.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [kind, dir, ...args] = process.argv.slice(2);
const home = process.env.CLAUDE_CONFIG_DIR ?? dir;
const session = join(home, `${kind}.session`);
const command = args.join(' ');
appendFileSync(join(dir, 'calls'), `${kind} ${command} ${process.env.CLAUDE_CONFIG_DIR ?? ''}\n`);
const lines = () => createInterface({ input: process.stdin });

if (command === 'auth status') {
  const loggedIn = existsSync(session);
  console.log(
    JSON.stringify(
      loggedIn
        ? { loggedIn, authMethod: 'claude.ai', email: 'a@example.com', subscriptionType: 'max' }
        : { loggedIn, authMethod: 'none' },
    ),
  );
  process.exit(loggedIn ? 0 : 1);
}
if (command === 'auth logout' || command === 'logout') {
  rmSync(session, { force: true });
  process.exit(0);
}
if (command === 'auth login') {
  process.stdout.write(
    "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.example/oauth?state=abc\nPaste code here if prompted > ",
  );
  lines().once('line', (code) => {
    if (code === 'good-code') {
      writeFileSync(session, '');
      process.exit(0);
    }
    console.error("Couldn't log in: That code wasn't accepted.");
    process.exit(1);
  });
}
if (command === 'login --device-auth') {
  // The real `grok` from npm is a wrapper that runs the CLI as its child.
  const native = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  writeFileSync(join(dir, 'native.pid'), String(native.pid));
  process.on('exit', () => native.kill());
  process.stderr.write(
    '\nTo sign in, open this URL in your browser:\n\n  https://accounts.example/oauth2/device?user_code=ABCD-1234\n\nConfirm this code in your browser:\n\n  ABCD-1234\n\n\u001b[90mOnly continue with a code you requested.\u001b[0m\n\nWaiting for authorization...\n',
  );
  // The test approves on the provider's page by writing this file.
  setInterval(() => {
    if (!existsSync(join(dir, 'approve'))) return;
    writeFileSync(session, '');
    process.exit(0);
  }, 20);
}
if (command === 'app-server') {
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  lines().on('line', (line) => {
    const { id, method } = JSON.parse(line);
    if (method === 'initialize') send({ id, result: {} });
    if (method === 'account/read') {
      const account = existsSync(session)
        ? { type: 'chatgpt', email: 'c@example.com', planType: 'plus' }
        : null;
      send({ id, result: { account, requiresOpenaiAuth: true } });
    }
    if (method === 'account/logout') {
      rmSync(session, { force: true });
      send({ id, result: {} });
    }
    if (method === 'account/login/start') {
      send({
        id,
        result: {
          type: 'chatgptDeviceCode',
          loginId: 'login-1',
          userCode: 'WXYZ-9876',
          verificationUrl: 'https://auth.example/device',
        },
      });
      setInterval(() => {
        if (!existsSync(join(dir, 'approve'))) return;
        writeFileSync(session, '');
        send({ method: 'account/login/completed', params: { success: true, loginId: 'login-1' } });
      }, 20);
    }
  });
}
