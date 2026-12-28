import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import * as webpush from 'web-push';

import { setConnection } from '../../db/index.js';
import { log } from '../../lib/logger.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

const testDb = createTestDb();
const { sqlite, db } = testDb;
// Point the real (process-wide) DB singleton at this file's in-memory DB before
// every test. A `mock.module('../../db/index.js')` here would replace the module
// for every later test file in the same `bun test` process (bun never restores
// module mocks), breaking any suite that calls `setConnection` on the real module.
function useTestConnection() {
  setConnection({
    db,
    schema: testDb.schema,
    sqlite,
    mode: 'sqlite',
    close: async () => sqlite.close(),
  });
}
useTestConnection();
const { pushSubscriptionBody } = await import('@funny/shared/contracts/push');
const { pushPort } = await import('../../trpc/ports/insights.js');
const { isPushEndpoint, saveSubscription, sendPush, removeSubscription, pushAgentResult } =
  await import('../../services/web-push.js');
const input = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/device',
  keys: { p256dh: 'a'.repeat(87), auth: 'a'.repeat(22) },
};
const payload = { title: 'funny', body: 'Finished', url: '/', tag: 'test' };
const originalEnv = {
  public: process.env.WEB_PUSH_PUBLIC_KEY,
  private: process.env.WEB_PUSH_PRIVATE_KEY,
  subject: process.env.WEB_PUSH_SUBJECT,
};
beforeEach(() => {
  useTestConnection();
  sqlite.exec('DELETE FROM push_subscriptions; DELETE FROM threads');
  process.env.WEB_PUSH_PUBLIC_KEY = 'public';
  process.env.WEB_PUSH_PRIVATE_KEY = 'private';
  process.env.WEB_PUSH_SUBJECT = 'mailto:test@example.com';
});
afterEach(() => {
  mock.restore();
  for (const [key, value] of Object.entries({
    WEB_PUSH_PUBLIC_KEY: originalEnv.public,
    WEB_PUSH_PRIVATE_KEY: originalEnv.private,
    WEB_PUSH_SUBJECT: originalEnv.subject,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
describe('Web Push', () => {
  test('rejects arbitrary outbound destinations and malformed subscriptions', async () => {
    for (const url of [
      'http://fcm.googleapis.com/x',
      'https://127.0.0.1/x',
      'https://fcm.googleapis.com.evil.test/x',
      'https://user@web.push.apple.com/x',
    ])
      expect(isPushEndpoint(url)).toBe(false);
    // The `push.subscribe` input schema refuses a non-push endpoint before the port runs.
    expect(
      pushSubscriptionBody.safeParse({ ...input, endpoint: 'https://localhost/x' }).success,
    ).toBe(false);
    expect(pushSubscriptionBody.safeParse(input).success).toBe(true);
  });
  test('sends only to the authenticated user and prevents another user deleting it', async () => {
    const send = spyOn(webpush, 'sendNotification').mockResolvedValue({
      statusCode: 201,
      body: '',
      headers: {},
    });
    await saveSubscription('alice', input);
    await removeSubscription('bob', input.endpoint);
    expect(await sendPush('bob', payload)).toBe(0);
    expect(await sendPush('alice', payload)).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toBe(JSON.stringify(payload));
  });
  test('removes expired subscriptions but retains transient failures', async () => {
    const send = spyOn(webpush, 'sendNotification').mockRejectedValue({ statusCode: 503 });
    await saveSubscription('alice', input);
    expect(await sendPush('alice', payload)).toBe(0);
    expect(sqlite.query('SELECT * FROM push_subscriptions').all()).toHaveLength(1);
    send.mockRejectedValue({ statusCode: 410 });
    await sendPush('alice', payload);
    expect(sqlite.query('SELECT * FROM push_subscriptions').all()).toHaveLength(0);
  });
  test('logs why a delivery failed, without the subscription path', async () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    spyOn(webpush, 'sendNotification').mockRejectedValue(
      Object.assign(new Error('Received unexpected response code'), { statusCode: 403 }),
    );
    await saveSubscription('alice', input);
    expect(await sendPush('alice', payload)).toBe(0);
    expect(warn).toHaveBeenCalledWith('Web Push delivery failed', {
      namespace: 'web-push',
      status: 403,
      host: 'fcm.googleapis.com',
      error: 'Error: Received unexpected response code',
    });
  });
  test('reports unavailable configuration instead of pretending to subscribe', async () => {
    delete process.env.WEB_PUSH_PRIVATE_KEY;
    const subscribed = await pushPort.subscribe('alice', input);
    expect(subscribed.isErr() && subscribed.error.status).toBe(503);
    expect(sqlite.query('SELECT * FROM push_subscriptions').all()).toHaveLength(0);
    expect((await pushPort.config())._unsafeUnwrap()).toEqual({ publicKey: null });
  });
});

test('completed scratch threads send without connected browsers; other users and stopped runs do not', async () => {
  const send = spyOn(webpush, 'sendNotification').mockResolvedValue({
    statusCode: 201,
    body: '',
    headers: {},
  });
  seedThread(db, { id: 'scratch-1', projectId: null, isScratch: 1, userId: 'alice' });
  await saveSubscription('alice', input);
  const event = { type: 'agent:result', threadId: 'scratch-1', data: { status: 'completed' } };
  await pushAgentResult('bob', event);
  await pushAgentResult('alice', { ...event, data: { status: 'stopped' } });
  expect(send).not.toHaveBeenCalled();
  await pushAgentResult('alice', event);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(send.mock.calls[0][1]))).toMatchObject({
    url: '/threads?thread=scratch-1',
    body: 'Agent finished',
  });
});

test('a result names its thread and its project', async () => {
  const send = spyOn(webpush, 'sendNotification').mockResolvedValue({
    statusCode: 201,
    body: '',
    headers: {},
  });
  seedProject(db, { id: 'push-project', name: 'Acme', userId: 'alice' });
  seedThread(db, { id: 'named', projectId: 'push-project', userId: 'alice', title: 'Fix login' });
  seedThread(db, {
    id: 'long',
    projectId: 'push-project',
    userId: 'alice',
    title: 'Read\nthis ' + '😀'.repeat(5000),
  });
  seedThread(db, { id: 'untitled', projectId: null, isScratch: 1, userId: 'alice', title: ' ' });
  await saveSubscription('alice', input);
  const pushed = async (threadId: string, status: string) => {
    await pushAgentResult('alice', { type: 'agent:result', threadId, data: { status } });
    return JSON.parse(String(send.mock.calls.at(-1)?.[1]));
  };
  expect(await pushed('named', 'completed')).toMatchObject({
    title: 'Fix login',
    body: 'Acme · Agent finished',
  });
  expect(await pushed('named', 'failed')).toMatchObject({ body: 'Acme · Agent failed' });
  // A title can be a whole prompt; the payload has a size limit.
  expect((await pushed('long', 'completed')).title).toBe('Read this ' + '😀'.repeat(109) + '…');
  // The block that lists the attached files is not part of what a person reads.
  seedThread(db, {
    id: 'attached',
    projectId: 'push-project',
    userId: 'alice',
    title: '<referenced-files>\n<file path="a.csv" />\n</referenced-files>\n\nread this',
  });
  expect((await pushed('attached', 'completed')).title).toBe('Read this');
  expect(await pushed('untitled', 'completed')).toMatchObject({
    title: 'funny',
    body: 'Agent finished',
  });
});

test('a turn that ended while a command holds the thread is not announced', async () => {
  const send = spyOn(webpush, 'sendNotification').mockResolvedValue({
    statusCode: 201,
    body: '',
    headers: {},
  });
  seedThread(db, { id: 'scratch-held', projectId: null, isScratch: 1, userId: 'alice' });
  await saveSubscription('alice', input);
  // What the runner sends for a held turn (openspec `thread-running-while-command-holds`).
  await pushAgentResult('alice', {
    type: 'agent:result',
    threadId: 'scratch-held',
    data: { status: 'running', held: true },
  });
  expect(send).not.toHaveBeenCalled();
});

test('the end of an issue factory step thread is not announced', async () => {
  const send = spyOn(webpush, 'sendNotification').mockResolvedValue({
    statusCode: 201,
    body: '',
    headers: {},
  });
  seedThread(db, {
    id: 'factory-step',
    projectId: null,
    isScratch: 1,
    userId: 'alice',
    source: 'factory',
  });
  await saveSubscription('alice', input);
  for (const status of ['completed', 'failed']) {
    await pushAgentResult('alice', {
      type: 'agent:result',
      threadId: 'factory-step',
      data: { status },
    });
  }
  expect(send).not.toHaveBeenCalled();
});
