import { checkProtocolBreaking } from './lib/check-protocol-breaking.ts';

checkProtocolBreaking({
  envVar: 'BROWSER_PROTOCOL_AGAINST',
  protoSubdir: 'protocol/browser/v1',
  label: 'browser protocol',
  catFileSubdir: 'protocol/browser/v1',
});
