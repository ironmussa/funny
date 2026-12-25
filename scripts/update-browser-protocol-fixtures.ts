import { StatusSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/common_pb.ts';
import { ControlEnvelopeSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/control_pb.ts';
import { ApplicationEventSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/events_pb.ts';
import { InteractiveEnvelopeSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/interactive_pb.ts';
import { NegotiationRequestSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/negotiation_pb.ts';
import { OperationRequestSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/operations_pb.ts';
import { CarrierEnvelopeSchema } from '../packages/shared/src/generated/browser-v1/browser/v1/transport_pb.ts';
import { updateProtocolFixtures } from './lib/update-protocol-fixtures.ts';

await updateProtocolFixtures(
  new URL('../protocol/browser/v1/fixtures/golden.json', import.meta.url),
  {
    'browser.v1.Status': StatusSchema,
    'browser.v1.NegotiationRequest': NegotiationRequestSchema,
    'browser.v1.OperationRequest': OperationRequestSchema,
    'browser.v1.ApplicationEvent': ApplicationEventSchema,
    'browser.v1.InteractiveEnvelope': InteractiveEnvelopeSchema,
    'browser.v1.ControlEnvelope': ControlEnvelopeSchema,
    'browser.v1.CarrierEnvelope': CarrierEnvelopeSchema,
  },
);
