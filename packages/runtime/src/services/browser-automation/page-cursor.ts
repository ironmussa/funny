/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The agent's pointer and action effects, drawn inside the page (openspec
 * `agent-browser-engine`, D13): an overlay over the panel is invisible in the
 * desktop app's native view, where Electron's tab covers funny's HTML, and is
 * missing from screenshots and recordings. Drawn in the page, it shows
 * wherever the page shows: native view, stream, screenshots, recordings.
 *
 * The overlay is inert: a fixed host element at the top of the stacking
 * order, `aria-hidden` (out of accessibility snapshots), `pointer-events:
 * none` (clicks reach the page below it), its content in a closed shadow root
 * the page cannot style or read. It is created on the first agent event, so a
 * page the agent never acts on carries nothing.
 */

import type { BrowserSessionAgentAction, BrowserSessionPointerKind } from '@funny/shared';

import type { CdpScriptClient } from './page-audio.js';

declare global {
  interface Window {
    funnyAgentCursor?: {
      pointer(x: number, y: number, kind: string): void;
      action(action: {
        kind: string;
        x?: number;
        y?: number;
        toX?: number;
        toY?: number;
        deltaX?: number;
        deltaY?: number;
        detail?: string;
      }): void;
    };
  }
}

/** Installed in every document; draws nothing until the agent acts. */
function cursorHook(): void {
  if (window.funnyAgentCursor) return;
  const LABELS = new Map(
    Object.entries({
      click: 'Click',
      double_click: 'Double-click',
      hover: 'Hover',
      type: 'Typing',
      fill: 'Fill',
      select: 'Select',
      press: 'Key',
      scroll: 'Scroll',
      drag: 'Drag',
      upload: 'Upload',
      screenshot: 'Screenshot',
    }),
  );
  let root: ShadowRoot | null = null;
  let arrow: HTMLElement | null = null;
  let chip: HTMLElement | null = null;
  let chipTimer = 0;

  const ensure = (): ShadowRoot => {
    if (root && root.host.isConnected) return root;
    const host = document.createElement('funny-agent-cursor');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('inert', '');
    // `!important` so a page's own styles cannot move, hide or un-inert it.
    host.style.cssText =
      'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:visible!important;contain:layout style!important;';
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      :host,*{pointer-events:none!important}
      .p{position:fixed;left:0;top:0;width:28px;height:28px;transition:transform .3s ease-out;will-change:transform}
      .p svg{width:28px;height:28px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
      .ring{position:fixed;width:48px;height:48px;margin:-24px 0 0 -24px;border-radius:50%;
        background:rgba(59,130,246,.45);animation:r .7s ease-out 2;pointer-events:none}
      @keyframes r{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}
      .chip{position:fixed;padding:2px 8px;border-radius:9999px;background:rgba(17,24,39,.9);color:#fff;
        font:500 12px/18px system-ui,sans-serif;white-space:nowrap;transform:translate(18px,22px);transition:opacity .2s}
      .trail{position:fixed;height:3px;background:rgba(59,130,246,.8);transform-origin:0 50%;border-radius:2px;animation:f 1.2s ease-out forwards}
      .scroll{position:fixed;margin:-14px 0 0 -14px;font:700 24px/28px system-ui;color:#fff;
        text-shadow:0 0 3px #000,0 0 3px #000;animation:f 1s ease-out forwards}
      @keyframes f{0%{opacity:1}70%{opacity:1}100%{opacity:0}}
    </style>`;
    arrow = document.createElement('div');
    arrow.className = 'p';
    arrow.style.visibility = 'hidden';
    arrow.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M4.04 2.24a1 1 0 0 1 1.32-.45l15.4 7.36a1 1 0 0 1-.1 1.86l-6.04 2.08-2.08 6.04a1 1 0 0 1-1.86.1L3.32 3.83a1 1 0 0 1 .72-1.59z" fill="#000" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>';
    chip = document.createElement('div');
    chip.className = 'chip';
    chip.style.opacity = '0';
    root.append(arrow, chip);
    (document.documentElement ?? document.body).append(host);
    return root;
  };

  const place = (x: number, y: number) => {
    ensure();
    if (!arrow || !chip) return;
    arrow.style.visibility = 'visible';
    arrow.style.transform = `translate(${x}px, ${y}px)`;
    chip.style.left = `${x}px`;
    chip.style.top = `${y}px`;
  };

  const ring = (x: number, y: number) => {
    const r = ensure();
    const el = document.createElement('div');
    el.className = 'ring';
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.addEventListener('animationend', () => el.remove(), { once: true });
    r.append(el);
  };

  type Action = Parameters<NonNullable<Window['funnyAgentCursor']>['action']>[0];

  /** The action's label by the pointer, fading after a moment. */
  const label = (a: Action) => {
    if (!chip) return;
    const name = LABELS.get(a.kind) ?? a.kind;
    chip.textContent = a.detail ? `${name} · ${a.detail}` : name;
    chip.style.opacity = a.x === undefined ? '0' : '1';
    clearTimeout(chipTimer);
    chipTimer = window.setTimeout(() => {
      if (chip) chip.style.opacity = '0';
    }, 1500);
  };

  /** A line from where a drag starts to where it ends. */
  const trail = (r: ShadowRoot, from: { x: number; y: number }, to: { x: number; y: number }) => {
    const el = document.createElement('div');
    el.className = 'trail';
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    el.style.left = `${from.x}px`;
    el.style.top = `${from.y}px`;
    el.style.width = `${Math.hypot(dx, dy)}px`;
    el.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    el.addEventListener('animationend', () => el.remove(), { once: true });
    r.append(el);
  };

  /** An arrow the way a scroll moves. */
  const scrollArrow = (r: ShadowRoot, a: Action) => {
    const dx = a.deltaX ?? 0;
    const dy = a.deltaY ?? 0;
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const el = document.createElement('div');
    el.className = 'scroll';
    el.textContent = horizontal ? (dx > 0 ? '→' : '←') : dy < 0 ? '↑' : '↓';
    el.style.left = `${a.x ?? innerWidth / 2}px`;
    el.style.top = `${a.y ?? innerHeight / 2}px`;
    el.addEventListener('animationend', () => el.remove(), { once: true });
    r.append(el);
  };

  window.funnyAgentCursor = {
    pointer(x, y, kind) {
      place(x, y);
      if (kind === 'click' || kind === 'down') ring(x, y);
    },
    action(a) {
      const r = ensure();
      const at = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : null;
      if (at) place(at.x, at.y);
      label(a);
      if (a.kind === 'drag' && at && a.toX !== undefined && a.toY !== undefined) {
        trail(r, at, { x: a.toX, y: a.toY });
      }
      if (a.kind === 'scroll') scrollArrow(r, a);
    },
  };
}

const HOOK = `(${cursorHook.toString()})();`;

const installed = new WeakSet<CdpScriptClient>();

/** Make the page able to draw the agent's actions, in this and every later document. */
export async function installPageCursor(client: CdpScriptClient): Promise<void> {
  if (!installed.has(client)) {
    installed.add(client);
    await client.addInitScript(HOOK);
  }
  await client.execute(HOOK).catch(() => {
    /* navigating; the init script installs it */
  });
}

/** Draw where the agent's pointer goes. Best effort, never awaited by the action. */
export function drawPagePointer(
  client: CdpScriptClient,
  point: { x: number; y: number },
  kind: BrowserSessionPointerKind,
): void {
  const call = `window.funnyAgentCursor?.pointer(${Math.round(point.x)}, ${Math.round(point.y)}, ${JSON.stringify(kind)})`;
  void client.execute(call).catch(() => {});
}

/** Draw an agent action's effect (label, drag trail, scroll arrow). Best effort. */
export function drawPageAction(client: CdpScriptClient, action: BrowserSessionAgentAction): void {
  void client.execute(`window.funnyAgentCursor?.action(${JSON.stringify(action)})`).catch(() => {});
}
