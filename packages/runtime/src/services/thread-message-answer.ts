/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * What `funny_send_to_thread` tells the agent that sent a message: what really
 * happened to it in the receiving thread (openspec thread-message-steer), so a
 * coordinator never takes a queued message for one its worker has read.
 */

import {
  threadMessageOutcomeSchema,
  type ThreadMessageMode,
  type ThreadMessageQueueReason,
} from '@funny/shared/contracts/thread-messages';

const READ_LATER = 'Read its answer later with funny_read_thread.';

const WAITS: Record<ThreadMessageQueueReason, string> = {
  turn: 'its agent is in the middle of a turn, and reads it when that turn ends',
  starting: 'its agent is just starting, and reads it when that turn ends',
  waiting: 'its agent waits for its user to answer a question, a plan or a permission first',
  command: 'one of its background commands is still running, and it is read after that',
  thinking:
    'its agent thinks at an effort (xhigh or max) whose turns are never cut, and reads it when the turn ends',
  unsupported: 'its running turn could not take the message, and reads it when that turn ends',
  sandbox: 'its sandbox waits for a free machine',
};

/** The server's answer, as far as it is told to the agent. */
interface SendAnswer {
  state?: string;
  outcome?: unknown;
  failure?: string;
}

export function describeThreadMessage(
  to: string,
  mode: ThreadMessageMode,
  answer: SendAnswer,
): string {
  if (answer.state === 'held') {
    const why = answer.failure ? ` (${answer.failure})` : '';
    const later =
      mode === 'queue' ? '' : ` Sent later, it waits for the running turn, without ${mode}.`;
    return (
      `The message is held in thread ${to}${why} until your owner sends or discards it. ` +
      `Nothing reached its agent yet.${later}`
    );
  }
  if (answer.state === 'failed') {
    return `The message was not delivered: thread ${to} was deleted or archived.`;
  }
  const outcome = threadMessageOutcomeSchema.safeParse(answer.outcome);
  if (!outcome.success) {
    return (
      `The message was sent to thread ${to}, but what it did there is not confirmed: it may be ` +
      'waiting in its queue. Check with funny_read_thread, which lists the queue; do not send it again.'
    );
  }
  switch (outcome.data.kind) {
    case 'started':
      return `Thread ${to} was idle: its agent started a turn with the message. ${READ_LATER}`;
    case 'steered':
      return `The running turn of thread ${to} was redirected with the message. ${READ_LATER}`;
    case 'interrupted':
      return `The running turn of thread ${to} was stopped, and a new one started with the message. ${READ_LATER}`;
    case 'queued': {
      const { reason, messageId } = outcome.data;
      const why = reason ? `: ${WAITS[reason]}` : ' until its running turn ends';
      const remove = messageId
        ? ` To take it out before that, call funny_remove_queued_message with thread "${to}" and messageId "${messageId}".`
        : '';
      return `NOT READ YET. The message waits in the queue of thread ${to}${why}.${remove}`;
    }
  }
}
