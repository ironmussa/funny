/**
 * The browser posts what the Content Security Policy blocked to
 * `/api/csp-report`. The body is untrusted: only a directive name and URLs cut
 * to origin and path may be recorded.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { cspReportRoutes, readCspReport, type CspViolation } from '../../routes/csp-report.js';

function report(fields: Record<string, string>): string {
  return JSON.stringify({ 'csp-report': fields });
}

function buildApp(now = () => 0) {
  const recorded: { violation: CspViolation; repeated: boolean }[] = [];
  const app = cspReportRoutes({
    now,
    record: (violation, repeated) => recorded.push({ violation, repeated }),
  });
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request('/', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/csp-report', ...headers },
    });
  return { post, recorded };
}

describe('readCspReport', () => {
  test('keeps the directive and the blocked origin and path, never the query', () => {
    const violation = readCspReport(
      report({
        'blocked-uri': 'http://127.0.0.1:3003/api/files/raw-signed?path=a.png&sig=SECRET#x',
        'document-uri': 'https://funny.example/projects/p1/threads/t1?panel=review',
        'effective-directive': 'img-src',
        'violated-directive': "img-src 'self' data:",
      }),
    );
    expect(violation).toEqual({
      directive: 'img-src',
      blocked: 'http://127.0.0.1:3003/api/files/raw-signed',
      documentPath: '/projects/p1/threads/t1',
    });
  });

  test('falls back to the first word of the violated directive', () => {
    const violation = readCspReport(
      report({
        'blocked-uri': 'http://localhost:4000/v1/logs',
        'violated-directive': "connect-src 'self'",
      }),
    );
    expect(violation?.directive).toBe('connect-src');
    expect(violation?.blocked).toBe('http://localhost:4000/v1/logs');
    expect(violation?.documentPath).toBe('unknown');
  });

  test('keeps the keyword the browser gives for a blocked inline or eval source', () => {
    expect(readCspReport(report({ 'blocked-uri': 'inline' }))?.blocked).toBe('inline');
    expect(readCspReport(report({ 'blocked-uri': 'eval' }))?.blocked).toBe('eval');
  });

  test('records nothing a caller made up', () => {
    const violation = readCspReport(
      report({
        'blocked-uri': 'not a url\nwith a second line',
        'document-uri': '<script>',
        'effective-directive': 'IMG-SRC; drop table',
      }),
    );
    expect(violation).toEqual({
      directive: 'unknown',
      blocked: 'unknown',
      documentPath: 'unknown',
    });
  });

  test('a long blocked path is cut', () => {
    const violation = readCspReport(
      report({ 'blocked-uri': `https://cdn.example/${'a'.repeat(1000)}` }),
    );
    expect(violation?.blocked.length).toBe(200);
  });

  test.each(['', 'not json', '[]', '{"csp-report":"x"}', '{"other":{}}'])(
    'a body that is not a report (%p) is refused',
    (body) => {
      expect(readCspReport(body)).toBeNull();
    },
  );
});

describe('POST /api/csp-report', () => {
  test('records a report and answers 204 with no body', async () => {
    const { post, recorded } = buildApp();
    const res = await post(
      report({
        'blocked-uri': 'http://localhost:4000/v1/logs',
        'effective-directive': 'connect-src',
      }),
    );
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(recorded).toEqual([
      {
        violation: {
          directive: 'connect-src',
          blocked: 'http://localhost:4000/v1/logs',
          documentPath: 'unknown',
        },
        repeated: false,
      },
    ]);
  });

  test('the same blocked location is marked repeated within a minute, then fresh again', async () => {
    let at = 0;
    const { post, recorded } = buildApp(() => at);
    const body = report({
      'blocked-uri': 'http://a.example/x?n=1',
      'effective-directive': 'img-src',
    });
    await post(body);
    at = 59_000;
    await post(
      report({ 'blocked-uri': 'http://a.example/x?n=2', 'effective-directive': 'img-src' }),
    );
    await post(report({ 'blocked-uri': 'http://a.example/y', 'effective-directive': 'img-src' }));
    at = 61_000;
    await post(body);
    expect(recorded.map((r) => r.repeated)).toEqual([false, true, false, false]);
  });

  test('a body that is not a report is answered 204 and not recorded', async () => {
    const { post, recorded } = buildApp();
    const res = await post('{"csp-report":42}');
    expect(res.status).toBe(204);
    expect(recorded).toEqual([]);
  });

  test('a body over the size limit is refused and not recorded', async () => {
    const { post, recorded } = buildApp();
    const res = await post(report({ 'blocked-uri': `http://a.example/${'a'.repeat(9000)}` }));
    expect(res.status).toBe(413);
    expect(recorded).toEqual([]);
  });
});

// The policy has to name the route, or the browser reports nowhere.
describe('the server policy', () => {
  test('names the report route, which is mounted before the session middleware', () => {
    const source = readFileSync(new URL('../../app.ts', import.meta.url), 'utf8');
    expect(source).toContain("const CSP_REPORT_PATH = '/api/csp-report';");
    expect(source).toContain('reportUri: CSP_REPORT_PATH');
    const mounted = source.indexOf('app.route(CSP_REPORT_PATH');
    expect(mounted).toBeGreaterThan(-1);
    expect(mounted).toBeLessThan(source.indexOf("app.use('/api/*', authMiddleware)"));
  });
});
