export function checkProtocolBreaking(opts: {
  envVar: string;
  protoSubdir: string;
  label: string;
  catFileSubdir: string;
}): never {
  const requestedRef = process.env[opts.envVar];
  const candidateRefs = requestedRef
    ? [requestedRef]
    : ['origin/develop', 'develop', 'origin/main', 'main'];

  function gitSucceeds(args: string[]): boolean {
    return Bun.spawnSync(['git', ...args], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
  }

  const baselineRef = candidateRefs.find(
    (candidate) =>
      gitSucceeds(['rev-parse', '--verify', candidate]) &&
      gitSucceeds(['cat-file', '-e', `${candidate}:${opts.catFileSubdir}`]),
  );

  if (!baselineRef) {
    console.log(
      `${opts.label}: no schema exists on a base branch; breaking check is not applicable`,
    );
    process.exit(0);
  }

  const resolved = Bun.spawnSync(['git', 'rev-parse', baselineRef], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  if (resolved.exitCode !== 0) process.exit(resolved.exitCode);

  const commit = new TextDecoder().decode(resolved.stdout).trim();
  const result = Bun.spawnSync(
    [
      'bunx',
      '--bun',
      '@bufbuild/buf',
      'breaking',
      opts.protoSubdir,
      '--against',
      `.git#ref=${commit},subdir=${opts.protoSubdir}`,
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  process.exit(result.exitCode);
}
