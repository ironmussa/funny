import { describe, expect, test } from 'bun:test';

import * as grpc from '@grpc/grpc-js';

import { parseGrpcEndpoint } from '../../services/grpc-endpoint.js';
import { runnerGrpcChannelOptions } from '../../services/grpc-runner-client.js';
import { requireRunnerGrpcEndpoint } from '../../services/runner-connection-supervisor.js';

describe('parseGrpcEndpoint', () => {
  test.each([
    ['https://grpc.example.com', 'grpc.example.com:443'],
    ['https://grpc.example.com:443', 'grpc.example.com:443'],
    ['grpcs://grpc.example.com:8443', 'grpc.example.com:8443'],
  ])('%s uses TLS', (endpoint, address) => {
    expect(parseGrpcEndpoint(endpoint)).toEqual({ address, secure: true });
  });

  test.each([
    ['server.railway.internal:50051', 'server.railway.internal:50051'],
    ['127.0.0.1:50051', '127.0.0.1:50051'],
    ['[::1]:50051', '[::1]:50051'],
    ['10.0.0.4:80', '10.0.0.4:80'],
    ['funny-server:50051', 'funny-server:50051'],
    ['http://grpc.example.com:50051', 'grpc.example.com:50051'],
  ])('%s is cleartext: a private address, or the operator said http', (endpoint, address) => {
    expect(parseGrpcEndpoint(endpoint)).toEqual({ address, secure: false });
  });

  test.each(['grpc.example.com:443', '8.8.8.8:50051', '169.254.1.1:50051'])(
    '%s is refused: it would send the token in the clear unasked',
    (endpoint) => {
      expect(() => parseGrpcEndpoint(endpoint)).toThrow(/names no scheme/);
      expect(() => requireRunnerGrpcEndpoint({ RUNNER_GRPC_ENDPOINT: endpoint })).toThrow(
        /names no scheme/,
      );
    },
  );

  test('an unknown scheme never falls back to cleartext', () => {
    expect(() => parseGrpcEndpoint('grpc://10.0.0.4:50051')).toThrow(/unknown scheme/);
    expect(() => parseGrpcEndpoint('server.internal')).toThrow(/must include a port/);
  });
});

test('a cleartext channel, the carrier’s loopback bridge included, never goes through a proxy', async () => {
  const contacted: string[] = [];
  const contact = Promise.withResolvers<void>();
  const listen = (name: string) =>
    Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open() {
          contacted.push(name);
          contact.resolve();
        },
        data() {},
      },
    });
  const bridge = listen('bridge');
  const proxy = listen('proxy');
  const variables = ['grpc_proxy', 'https_proxy', 'http_proxy', 'no_grpc_proxy', 'no_proxy'];
  const saved = variables.map((name) => process.env[name]);
  for (const name of variables) {
    if (name.startsWith('no')) delete process.env[name];
    else process.env[name] = `http://127.0.0.1:${proxy.port}`;
  }
  const client = new grpc.Client(
    `127.0.0.1:${bridge.port}`,
    grpc.credentials.createInsecure(),
    runnerGrpcChannelOptions(false),
  );
  try {
    client.getChannel().getConnectivityState(true);
    await contact.promise;
    expect(contacted).toEqual(['bridge']);
  } finally {
    client.close();
    bridge.stop(true);
    proxy.stop(true);
    variables.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
});
