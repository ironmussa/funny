import { resolve } from 'node:path';

import * as grpc from '@grpc/grpc-js';

import {
  type ControlCall,
  bindGrpcServer,
  certificatePath,
  loadRunnerService,
  repositoryRoot,
  runnerToken,
  shutdownGrpcServer,
} from './grpc-helpers';

function control(call: ControlCall): void {
  const authorization = call.metadata.get('authorization')[0];
  if (authorization !== `Bearer ${runnerToken}`) {
    const error = Object.assign(new Error('invalid runner metadata'), {
      code: grpc.status.UNAUTHENTICATED,
      details: 'invalid runner metadata',
    });
    call.destroy(error);
    return;
  }

  let negotiated = false;
  call.on('data', (request: ProtoMessage) => {
    if (negotiated || request.message !== 'hello') return;
    negotiated = true;

    const metadata = new grpc.Metadata();
    metadata.set('x-harness-authenticated-runner', 'runner-harness');
    call.sendMetadata(metadata);
    call.write({
      hello: {
        selectedVersion: { major: 2, minor: 0 },
        sessionEpoch: '1',
        enabledCapabilities: ['RUNNER_CAPABILITY_OPERATIONS'],
        effectiveLimits: {
          maxMessageBytes: 4_194_304,
          maxFrameBytes: 65_536,
          maxPendingOperations: 8,
          maxActiveTunnels: 2,
          maxActiveTerminals: 2,
          maxBufferedBytesPerClass: '1048576',
        },
        heartbeatInterval: { seconds: '5' },
        heartbeatTimeout: { seconds: '15' },
      },
    });
    call.end();
  });
}

const httpServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ status: 'ok', transport: 'http' });
    return new Response('not found', { status: 404 });
  },
});

const grpcServer = new grpc.Server();
grpcServer.addService(loadRunnerService(), { control });

try {
  const grpcPort = await bindGrpcServer(grpcServer);
  const health = await fetch(`http://127.0.0.1:${httpServer.port}/health`);
  if (!health.ok) throw new Error(`coexisting HTTP listener returned ${health.status}`);

  const client = Bun.spawn(
    [
      'cargo',
      'run',
      '--locked',
      '--quiet',
      '--manifest-path',
      resolve(repositoryRoot, 'packages', 'runner-protocol-rust', 'Cargo.toml'),
      '--bin',
      'grpc-compat-client',
      '--',
      `https://127.0.0.1:${grpcPort}`,
      certificatePath,
      runnerToken,
    ],
    { cwd: repositoryRoot, stdout: 'pipe', stderr: 'pipe' },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    client.exited,
    new Response(client.stdout).text(),
    new Response(client.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`Tonic client failed (${exitCode}): ${stderr.trim()}`);

  // SAFETY: stdout is the JSON object grpc-compat-client prints when it exits 0 (checked
  // above); both fields are compared with their expected values below.
  const result = JSON.parse(stdout) as {
    authenticatedRunner?: string;
    protocolMajor?: number;
  };
  if (result.authenticatedRunner !== 'runner-harness' || result.protocolMajor !== 2) {
    throw new Error(`unexpected Tonic result: ${stdout.trim()}`);
  }

  console.info(
    JSON.stringify({
      status: 'passed',
      bun: Bun.version,
      grpcPort,
      httpPort: httpServer.port,
      ...result,
    }),
  );
} finally {
  httpServer.stop(true);
  await shutdownGrpcServer(grpcServer);
}
