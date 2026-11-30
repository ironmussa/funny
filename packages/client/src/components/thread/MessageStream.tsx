import { FrozenMessageStream } from './FrozenMessageStream';
import type { MessageStreamProps } from './message-stream-types';

export type { MessageStreamHandle, MessageStreamProps } from './message-stream-types';

/**
 * A thread's message stream: the frozen viewer (in-flow rows, native scroll).
 * It was once a choice between this and the virtualized list.
 */
export function MessageStream(props: MessageStreamProps) {
  return <FrozenMessageStream {...props} />;
}
