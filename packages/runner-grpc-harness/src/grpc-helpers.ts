import { resolve } from 'node:path';

import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';

export const runnerToken = 'runner-grpc-harness-token';

const packageRoot = resolve(import.meta.dir, '..');
export const repositoryRoot = resolve(packageRoot, '..', '..');
export const certificatePath = resolve(packageRoot, 'fixtures', 'server-cert.pem');
export const privateKeyPath = resolve(packageRoot, 'fixtures', 'server-key.pem');

const protocolPath = resolve(repositoryRoot, 'protocol', 'runner', 'v2', 'control.proto');

export type ProtoField =
  | string
  | number
  | boolean
  | Uint8Array
  | ProtoField[]
  | ProtoMessage
  | undefined;
export interface ProtoMessage {
  [field: string]: ProtoField;
}
export type ControlCall = grpc.ServerDuplexStream<ProtoMessage, ProtoMessage>;

export function loadRunnerService(): grpc.ServiceDefinition {
  const definition = loadSync(protocolPath, {
    defaults: false,
    enums: String,
    keepCase: false,
    longs: String,
    oneofs: true,
    includeDirs: [resolve(repositoryRoot, 'protocol')],
  });
  const root = grpc.loadPackageDefinition(definition);
  // SAFETY: protocolPath declares `package runner.v2` with `service RunnerTransportService`,
  // so the loaded root has runner.v2.RunnerTransportService as a service constructor.
  const runner = root.runner as grpc.GrpcObject;
  // SAFETY: `v2` is the namespace object of `package runner.v2`.
  const v2 = runner.v2 as grpc.GrpcObject;
  // SAFETY: `RunnerTransportService` is the service declared in `package runner.v2`.
  const ctor = v2.RunnerTransportService as grpc.ServiceClientConstructor;
  return ctor.service;
}

export async function bindGrpcServer(server: grpc.Server): Promise<number> {
  const certificate = Buffer.from(await Bun.file(certificatePath).arrayBuffer());
  const privateKey = Buffer.from(await Bun.file(privateKeyPath).arrayBuffer());
  const credentials = grpc.ServerCredentials.createSsl(null, [
    { cert_chain: certificate, private_key: privateKey },
  ]);
  return await new Promise<number>((resolvePort, reject) => {
    server.bindAsync('127.0.0.1:0', credentials, (error, port) => {
      if (error) reject(error);
      else resolvePort(port);
    });
  });
}

export async function shutdownGrpcServer(server: grpc.Server): Promise<void> {
  await new Promise<void>((resolveShutdown, reject) => {
    server.tryShutdown((error) => {
      if (error) reject(error);
      else resolveShutdown();
    });
  });
}
