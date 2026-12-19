/**
 * Content Security Policy violation reports.
 *
 *   POST /api/csp-report — the browser's own report of a request the policy blocked
 *
 * The policy in `app.ts` names this path in `report-uri`, so the browser posts
 * here by itself: no client code, and a report is not subject to `connect-src`.
 * That matters because one thing the policy can block is the client's own
 * telemetry export (an OTLP endpoint on another origin), which would otherwise
 * fail without leaving a trace anywhere.
 *
 * Mounted before the session middleware (the login page has a policy too), so
 * the body is untrusted: it is size-capped, validated, and only a directive
 * name and URLs cut down to origin and path are recorded. A blocked URL's query
 * is never kept: signed file URLs carry their token there.
 */

import { parseStoredJson } from '@funny/shared/json-validation';
import { Hono } from 'hono';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import type { ServerEnv } from '../lib/types.js';

/** Largest report body read; a real report is well under 2 KB. */
const MAX_REPORT_BYTES = 8 * 1024;
/** One log line per directive and blocked location in this window; the metric counts every report. */
const LOG_REPEAT_MS = 60_000;
/** Distinct directive and location pairs remembered for that window. */
const MAX_REMEMBERED = 500;
const MAX_LOCATION_LENGTH = 200;

const reportSchema = z.object({
  'csp-report': z.object({
    'blocked-uri': z.string().optional(),
    'document-uri': z.string().optional(),
    'effective-directive': z.string().optional(),
    'violated-directive': z.string().optional(),
    disposition: z.string().optional(),
  }),
});

/** What is recorded of one report. */
export interface CspViolation {
  /** The directive that blocked the request (`img-src`, `connect-src`, …), or `unknown`. */
  directive: string;
  /** The blocked URL's origin and path, or the keyword the browser gave (`inline`, `eval`, …). */
  blocked: string;
  /** The path of the page that made the request. */
  documentPath: string;
}

const DIRECTIVE = /^[a-z][a-z-]{1,39}$/;
const KEYWORD = /^[a-z][a-z-]{0,29}$/;

function directiveOf(raw: string | undefined): string {
  const name = raw?.trim().split(/\s+/)[0] ?? '';
  return DIRECTIVE.test(name) ? name : 'unknown';
}

/** Origin and path of a URL, without its query or fragment. */
function locationOf(raw: string | undefined): string {
  const value = raw?.trim() ?? '';
  if (KEYWORD.test(value)) return value;
  if (!URL.canParse(value)) return 'unknown';
  const url = new URL(value);
  const origin = url.origin === 'null' ? url.protocol : url.origin;
  return `${origin}${url.pathname}`.slice(0, MAX_LOCATION_LENGTH);
}

function pathOf(raw: string | undefined): string {
  const value = raw?.trim() ?? '';
  if (!URL.canParse(value)) return 'unknown';
  return new URL(value).pathname.slice(0, MAX_LOCATION_LENGTH);
}

/** The recordable part of a report body, or null when the body is not a report. */
export function readCspReport(body: string): CspViolation | null {
  const parsed = parseStoredJson(reportSchema, body, 'csp report');
  if (!parsed.ok) return null;
  const report = parsed.value['csp-report'];
  return {
    directive: directiveOf(report['effective-directive'] ?? report['violated-directive']),
    blocked: locationOf(report['blocked-uri']),
    documentPath: pathOf(report['document-uri']),
  };
}

interface CspReportDeps {
  /** Receives every valid report. */
  record?: (violation: CspViolation, repeated: boolean) => void;
  now?: () => number;
}

function recordViolation(violation: CspViolation, repeated: boolean): void {
  metric('csp.violation', 1, { unit: '1', attributes: { directive: violation.directive } });
  if (repeated) return;
  log.warn('Content Security Policy blocked a request', { namespace: 'csp', ...violation });
}

export function cspReportRoutes(deps: CspReportDeps = {}) {
  const record = deps.record ?? recordViolation;
  const now = deps.now ?? Date.now;
  const lastLogged = new Map<string, number>();

  const seenRecently = (key: string, at: number): boolean => {
    const last = lastLogged.get(key);
    if (last !== undefined && at - last < LOG_REPEAT_MS) return true;
    if (lastLogged.size >= MAX_REMEMBERED) lastLogged.clear();
    lastLogged.set(key, at);
    return false;
  };

  const routes = new Hono<ServerEnv>();
  routes.post('/', async (c) => {
    if (Number(c.req.header('content-length') ?? 0) > MAX_REPORT_BYTES) return c.body(null, 413);
    const body = await c.req.text();
    if (body.length > MAX_REPORT_BYTES) return c.body(null, 413);
    const violation = readCspReport(body);
    // A browser ignores the answer, so a body that is not a report gets the same one.
    if (violation) {
      record(violation, seenRecently(`${violation.directive} ${violation.blocked}`, now()));
    }
    return c.body(null, 204);
  });
  return routes;
}
