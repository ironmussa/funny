/**
 * The policy allows the client's telemetry endpoint, and only its origin: the
 * rest of `connect-src` stays closed (Security HI-9).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { clientTelemetryOrigins } from '../lib/csp-origins.js';

describe('clientTelemetryOrigins', () => {
  test('is the origin of the endpoint, without its path, query or credentials', () => {
    expect(clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: 'http://localhost:4000' })).toEqual([
      'http://localhost:4000',
    ]);
    expect(
      clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: ' https://user:pw@otel.example/v1/x?y=1 ' }),
    ).toEqual(['https://otel.example']);
  });

  test('is empty when the endpoint is unset, not a URL, or not http(s)', () => {
    expect(clientTelemetryOrigins({})).toEqual([]);
    expect(clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: '' })).toEqual([]);
    expect(clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: '/otlp' })).toEqual([]);
    expect(clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: 'wss://otel.example' })).toEqual([]);
    expect(clientTelemetryOrigins({ VITE_OTLP_ENDPOINT: "'unsafe-inline' *" })).toEqual([]);
  });

  test('the server policy adds it to connect-src and to nothing else', () => {
    const source = readFileSync(new URL('../app.ts', import.meta.url), 'utf8');
    expect(source).toContain(
      'connectSrc: ["\'self\'", ...AVATAR_ORIGINS, ...CLIENT_TELEMETRY_ORIGINS]',
    );
    expect(source.match(/CLIENT_TELEMETRY_ORIGINS/g)).toHaveLength(2);
  });
});
