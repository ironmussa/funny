import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { getCodeInput } from '@/components/tool-cards/code-input';
import {
  browserRecordingPath,
  getMcpSummary,
  mcpResultPreview,
  mcpToolTitle,
  parseMcpResult,
  parseMcpToolName,
  spawnedThreadId,
} from '@/components/tool-cards/mcp-tool';
import { McpToolCard } from '@/components/tool-cards/McpToolCard';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// The output the screenshot showed as raw JSON: one markdown text block plus meta.
const ENVELOPE = JSON.stringify({
  content: [
    {
      type: 'text',
      text: '# Browser Interaction Troubleshooting\n- Do not inspect browser-use source code.\n- Keep the existing browser binding.',
    },
  ],
  _meta: { 'codex/nodeReplExecutionDurationMs': 1 },
  structured_content: null,
});

describe('mcp-tool helpers', () => {
  test('splits server and tool, keeping underscores inside the server name', () => {
    expect(parseMcpToolName('mcp__cua_repl__js')).toEqual({ server: 'cua_repl', tool: 'js' });
    expect(parseMcpToolName('mcp__github__create_pull_request')).toEqual({
      server: 'github',
      tool: 'create_pull_request',
    });
    expect(parseMcpToolName('Bash')).toBeNull();
    expect(parseMcpToolName('mcp__broken')).toBeNull();
  });

  test('titles are friendly: known actions, humanized ids, server prefix dropped', () => {
    const t = (key: string) => key;
    expect(mcpToolTitle({ server: 'funny', tool: 'funny_run_command' }, t)).toBe(
      'Funny · tools.mcp.commandLaunched',
    );
    expect(mcpToolTitle({ server: 'linear', tool: 'get_issue' }, t)).toBe('Linear · Get Issue');
    expect(mcpToolTitle({ server: 'codegraph', tool: 'codegraph_search' }, t)).toBe(
      'CodeGraph · Search',
    );
    expect(mcpToolTitle({ server: 'convex', tool: 'runOneoffQuery' }, t)).toBe(
      'Convex · Run Oneoff Query',
    );
    expect(mcpToolTitle({ server: 'my-server', tool: 'do_it' }, t)).toBe('My Server · Do It');
  });

  test('browser dialog, appearance and recording tools have titles and summaries', () => {
    const t = (key: string) => key;
    const browser = (tool: string) => ({ server: 'funny_browser', tool });
    expect(mcpToolTitle(browser('browser_recording_stop'), t)).toMatch(
      / · tools\.mcp\.browserRecordingStop$/,
    );
    expect(getMcpSummary({ accept: false }, browser('browser_dialog'))?.text).toBe('dismiss');
    expect(
      getMcpSummary({ accept: true, promptText: 'Ada' }, browser('browser_dialog'))?.text,
    ).toBe('accept · "Ada"');
    expect(getMcpSummary({ colorScheme: 'dark' }, browser('browser_set_appearance'))?.text).toBe(
      'dark',
    );
    expect(
      getMcpSummary({ action: 'upload', ref: 'e4', paths: ['a.png'] }, browser('browser_act'))
        ?.text,
    ).toBe('upload e4 · a.png');
    expect(mcpToolTitle(browser('browser_request_takeover'), t)).toMatch(
      / · tools\.mcp\.browserRequestTakeover$/,
    );
    expect(
      getMcpSummary({ reason: 'Log in to GitHub' }, browser('browser_request_takeover'))?.text,
    ).toBe('Log in to GitHub');
  });

  test('the recording path is read only from browser_recording_stop results', () => {
    const text = 'Recording saved: /home/u/.funny/assets/rec.mp4\n3s, 40 frames.';
    expect(
      browserRecordingPath({ server: 'funny_browser', tool: 'browser_recording_stop' }, text),
    ).toBe('/home/u/.funny/assets/rec.mp4');
    expect(browserRecordingPath({ server: 'funny_browser', tool: 'browser_status' }, text)).toBe(
      null,
    );
  });

  test('summary prefers the title; code input takes its language from the tool', () => {
    const parsed = { code: 'nodeRepl.write(1)', title: 'Resolve the Cloudflare panel' };
    expect(getMcpSummary(parsed)).toEqual({ key: 'title', text: 'Resolve the Cloudflare panel' });
    expect(getCodeInput(parsed, 'js')).toEqual({
      key: 'code',
      code: 'nodeRepl.write(1)',
      language: 'javascript',
    });
    expect(getCodeInput({ sql: 'select 1' }, 'run')?.language).toBe('sql');
    expect(getCodeInput({ title: 'x' }, 'js')).toBeNull();
  });

  test('parses the MCP envelope into parts, duration and error flag', () => {
    const result = parseMcpResult(ENVELOPE)!;
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ kind: 'text', markdown: true });
    expect(result.durationMs).toBe(1);
    expect(result.isError).toBe(false);
    expect(result.structured).toBeNull();
    expect(mcpResultPreview(result)).toBe('Browser Interaction Troubleshooting');

    const failed = parseMcpResult(
      JSON.stringify({ content: [{ type: 'text', text: 'boom' }], isError: true }),
    )!;
    expect(failed.isError).toBe(true);
  });

  test('anything that is not an MCP envelope is left to the raw view', () => {
    expect(parseMcpResult('plain text')).toBeNull();
    expect(parseMcpResult('{"ok": true}')).toBeNull();
    expect(parseMcpResult('{"content": [{"type": "mystery"}]}')).toBeNull();
    expect(parseMcpResult('{not json')).toBeNull();
  });

  test('images only inline as image data URLs', () => {
    const ok = parseMcpResult(
      JSON.stringify({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] }),
    )!;
    expect(ok.parts[0]).toEqual({
      kind: 'image',
      src: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
    });
    expect(
      parseMcpResult(
        JSON.stringify({ content: [{ type: 'image', data: 'AAAA', mimeType: 'text/html' }] }),
      ),
    ).toBeNull();
  });
  test('the spawned thread id is read from a funny_spawn_thread result only', () => {
    const spawn = { server: 'funny', tool: 'funny_spawn_thread' };
    const text =
      'Spawned thread "Commit pending" (id k82YprbZ5dVJga1h3MeWQ) in local mode. Running.';
    expect(spawnedThreadId(spawn, text)).toBe('k82YprbZ5dVJga1h3MeWQ');
    expect(spawnedThreadId(spawn, 'Could not spawn a thread: no project')).toBeNull();
    expect(spawnedThreadId({ server: 'funny', tool: 'funny_read_thread' }, text)).toBeNull();
  });
});

describe('McpToolCard', () => {
  const props = {
    mcp: { server: 'cua_repl', tool: 'js' },
    parsed: { code: 'nodeRepl.write(1)', title: 'Resolve the Cloudflare panel' },
    output: ENVELOPE,
    displayTime: '1m',
  };

  test('a finished card shows server, tool and duration; its title and result when open', async () => {
    renderWithProviders(<McpToolCard {...props} />);
    expect(screen.getByText('REPL · tools.mcp.runJavaScript')).toBeInTheDocument();
    expect(screen.queryByText('Resolve the Cloudflare panel')).not.toBeInTheDocument();
    expect(screen.getByText('1ms')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-output-preview')).not.toBeInTheDocument();
    // Open, the header says what the call did.
    fireEvent.click(screen.getByTestId('mcp-tool-card-toggle'));
    expect(screen.getByText('Resolve the Cloudflare panel')).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('expanded, the result is rendered as content and the raw JSON is one click away', async () => {
    renderWithProviders(<McpToolCard {...props} />);
    fireEvent.click(screen.getByTestId('mcp-tool-card-toggle'));
    expect(screen.queryByText(/"_meta"/)).not.toBeInTheDocument();
    expect(screen.getByText(/Keep the existing browser binding/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mcp-tool-card-raw-toggle'));
    expect(screen.getByText(/_meta/)).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('an error result is flagged in the header', async () => {
    renderWithProviders(
      <McpToolCard
        {...props}
        output={JSON.stringify({ content: [{ type: 'text', text: 'boom' }], isError: true })}
      />,
    );
    expect(screen.getByTestId('mcp-tool-card-error')).toBeInTheDocument();
    expect(screen.getByTestId('tool-output-preview')).toHaveTextContent('boom');
    await flushAsyncUpdates();
  });

  test('a saved browser recording is previewed as a video', async () => {
    const output = JSON.stringify({
      content: [{ type: 'text', text: 'Recording saved: /tmp/assets/rec.mp4\n2s, 12 frames.' }],
    });
    renderWithProviders(
      <McpToolCard
        mcp={{ server: 'funny_browser', tool: 'browser_recording_stop' }}
        parsed={{}}
        output={output}
        displayTime={null}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-tool-card-toggle'));
    const preview = screen.getByTestId('media-preview');
    expect(preview).toHaveAttribute('data-media-kind', 'video');
    expect(preview.querySelector('video')?.getAttribute('src')).toBe(
      '/api/files/raw?path=%2Ftmp%2Fassets%2Frec.mp4',
    );
    await flushAsyncUpdates();
  });

  test('a spawned thread offers an Open thread link while collapsed', async () => {
    const output = JSON.stringify({
      content: [
        { type: 'text', text: 'Spawned thread "Commit" (id child_1) in local mode. Running.' },
      ],
    });
    renderWithProviders(
      <McpToolCard
        mcp={{ server: 'funny', tool: 'funny_spawn_thread' }}
        parsed={{ title: 'Commit', prompt: 'commit it' }}
        output={output}
        displayTime={null}
      />,
    );
    expect(screen.getByTestId('mcp-tool-card-open-spawned-thread-child_1')).toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

describe('McpToolCard as a row of a group', () => {
  const control = { server: 'funny', tool: 'funny_factory_control' };
  const input = { runId: '18b5e150-6892-4fa5-b622-fe40aaf4f7f8', action: 'retry' };
  const answer = 'Retried. The run is now:\n• #731 — requested (step retrying) — run 18b5e150';

  test('a factory control says its action and the issue of the run', () => {
    expect(getMcpSummary(input, control, answer)?.text).toBe('retry #731');
    // Still running, or refused: the answer names no issue.
    expect(getMcpSummary(input, control)?.text).toBe('retry 18b5e150');
    renderWithProviders(
      <McpToolCard mcp={control} parsed={input} output={answer} hideLabel displayTime={null} />,
    );
    expect(screen.getByText('retry #731')).toBeInTheDocument();
    expect(screen.queryByText('Funny · Factory Control')).not.toBeInTheDocument();
  });

  test('a call with nothing to summarize keeps its name instead of a blank row', () => {
    renderWithProviders(
      <McpToolCard
        mcp={{ server: 'funny', tool: 'funny_factory_runs' }}
        parsed={{}}
        output="3 factory run(s)"
        hideLabel
        inGroup
        displayTime={null}
      />,
    );
    expect(screen.getByText('Funny · Factory Runs')).toBeInTheDocument();
  });

  test('a finished row of a mixed group shows its name and its summary', () => {
    renderWithProviders(
      <McpToolCard mcp={control} parsed={input} output={answer} inGroup displayTime={null} />,
    );
    expect(screen.getByText('Funny · Factory Control')).toBeInTheDocument();
    expect(screen.getByText('retry #731')).toBeInTheDocument();
  });
});
