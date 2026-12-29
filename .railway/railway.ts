import { defineRailway, postgres, project, service, volume } from 'railway/iac';

export default defineRailway(() => {
  const Postgres = postgres('Postgres', { region: 'us-east4-eqdc4a' });
  Postgres.networking = { privateNetworkEndpoint: 'postgres', tcpProxies: { '5432': {} } };
  // The runner's data since 2026-12-23. The name is the one Railway gave it.
  const funnyRunnerVolume = volume('funny-runner-2026-12-23 00:44 UTC', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'us-east4-eqdc4a',
    sizeMB: 20000,
  });
  // The runner's volume before that, mounted by no service. Declared so that an
  // apply does not delete it.
  const funnyRunnerOldVolume = volume('funny-runner-volume', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'us-east4-eqdc4a',
    sizeMB: 10000,
  });
  const funnyServerVolumeYHrb = volume('funny-server-volume-YHrb', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'us-east4-eqdc4a',
    sizeMB: 5000,
  });
  const postgresVolume = volume('postgres-volume', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'us-east4-eqdc4a',
    sizeMB: 5000,
  });
  // The central server (was railway.json).
  const funnyServer = service('funny-server', {
    build: {
      buildCommand: 'bun run build:server-deploy',
      buildEnvironment: 'V3',
      builder: 'RAILPACK',
    },
    start: 'bun run start:railway',
    healthcheck: '/api/health',
    healthcheckTimeout: 300,
    // Restarts on failure (Railway's default policy), at most 5 times.
    deploy: { restartPolicyMaxRetries: 5 },
    replicas: { 'us-east4-eqdc4a': 1 },
    volumeMounts: { '/data': funnyServerVolumeYHrb },
  });
  // The runner (was railway.runner.json): outbound only, so no healthcheck or domain.
  const funnyRunner = service('funny-runner', {
    build: {
      buildCommand: 'bun run build:runner-deploy',
      buildEnvironment: 'V3',
      builder: 'RAILPACK',
    },
    start: 'sh scripts/start-railway-runner.sh',
    // Restarts on failure, at most 10 times: Railway's defaults, so nothing to set.
    replicas: { 'us-east4-eqdc4a': 1 },
    volumeMounts: { '/data': funnyRunnerVolume },
  });

  // The machine funny is developed on (docs/guides/railway-dev-machine.md): a
  // runner of its own, dedicated to the funny project, where agents also start
  // `bun run dev:instance --public-url`. Its domain, made with `railway domain`,
  // targets the instance's client port, never the runner.
  const funnyDevVolume = volume('funny-dev-volume', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'us-east4-eqdc4a',
    sizeMB: 30000,
  });
  const funnyDev = service('funny-dev', {
    build: {
      buildCommand: 'bun run build:runner-deploy',
      buildEnvironment: 'V3',
      builder: 'RAILPACK',
    },
    start: 'sh scripts/start-railway-runner.sh',
    replicas: { 'us-east4-eqdc4a': 1 },
    volumeMounts: { '/data': funnyDevVolume },
  });

  return project('funny', {
    variables: { managed: false },
    resources: [
      funnyServer,
      Postgres,
      funnyRunner,
      funnyRunnerVolume,
      funnyRunnerOldVolume,
      funnyDev,
      funnyDevVolume,
      funnyServerVolumeYHrb,
      postgresVolume,
    ],
  });
});
