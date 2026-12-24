import { checkProtocolBreaking } from './lib/check-protocol-breaking.ts';

checkProtocolBreaking({
  envVar: 'RUNNER_PROTOCOL_AGAINST',
  protoSubdir: 'protocol',
  label: 'runner protocol',
  catFileSubdir: 'protocol/runner/v2',
});
