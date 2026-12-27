/**
 * Page audio on/off for a browser session.
 *
 * Chromium has no per-tab mute in CDP, and `--mute-audio` silences the whole
 * browser for good. So muting happens inside the page: every `<audio>` /
 * `<video>` element is held muted, and every `AudioContext` suspended, until
 * the session is unmuted. The hook runs in every document, cross-origin frames
 * included (its init script runs before page scripts on each navigation), so a
 * page cannot start playing sound before it is muted. Elements outside the
 * document (`new Audio()`) and in shadow roots are held too: their events never
 * reach `document`. A tab of the desktop app is muted by Electron instead.
 *
 * Sessions start muted: the panel streams pixels only, and the sound would
 * play on the runner host — also after the panel detached from the session.
 */

import type { ChromeSession, EvaluatedValue } from '@funny/core/chrome';
import type { BrowserSessionHostKind } from '@funny/shared';

import { log } from '../../lib/logger.js';

declare global {
  interface Window {
    __funnyAudio?: {
      set(muted: boolean): void;
      /** Diagnostics: the hook's view of this document's audio. */
      state(): {
        muted: boolean;
        contexts: string[];
        media: Array<{ muted: boolean; paused: boolean }>;
      };
    };
  }
}

/** Installed in every frame; `initial` is the session's state when the document starts. */
function audioHook(initial: boolean): void {
  if (window.__funnyAudio) {
    window.__funnyAudio.set(initial);
    return;
  }
  let muted = initial;
  // Only undo what the hook did: a page's own mute choices survive unmuting.
  const mutedByUs = new WeakSet<HTMLMediaElement>();
  const contexts = new Set<AudioContext>();
  const suspendedByUs = new WeakSet<AudioContext>();

  const holdElement = (el: HTMLMediaElement) => {
    if (muted && !el.muted) {
      el.muted = true;
      mutedByUs.add(el);
    }
  };
  const holdContext = (ctx: AudioContext) => {
    if (muted && ctx.state === 'running') {
      suspendedByUs.add(ctx);
      void ctx.suspend();
    }
  };

  // Elements `document` cannot find or hear: outside the document, or in a
  // shadow root. Weak, since a game makes a `new Audio()` per sound.
  const tracked = new Set<WeakRef<HTMLMediaElement>>();
  const known = new WeakSet<HTMLMediaElement>();
  const forget = new FinalizationRegistry<WeakRef<HTMLMediaElement>>((ref) => tracked.delete(ref));
  const track = (el: HTMLMediaElement) => {
    if (!known.has(el)) {
      known.add(el);
      const ref = new WeakRef(el);
      tracked.add(ref);
      forget.register(el, ref);
      el.addEventListener('play', () => holdElement(el));
      el.addEventListener('volumechange', () => holdElement(el));
    }
    holdElement(el);
  };
  const mediaElements = () => {
    const all = new Set(document.querySelectorAll<HTMLMediaElement>('audio, video'));
    for (const ref of tracked) {
      const el = ref.deref();
      if (el) all.add(el);
    }
    return [...all];
  };

  // `play` and `volumechange` do not bubble: listen in the capture phase.
  // SAFETY: `play` and `volumechange` are media events; the browser dispatches
  // them only with an HTMLMediaElement (audio / video) as the target.
  const mediaTarget = (e: Event) => e.target as HTMLMediaElement;
  const listen = (root: Document | ShadowRoot) => {
    root.addEventListener('play', (e) => track(mediaTarget(e)), true);
    root.addEventListener('volumechange', (e) => track(mediaTarget(e)), true);
  };
  listen(document);

  const nativeAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(this: Element, init: ShadowRootInit) {
    const root = nativeAttachShadow.call(this, init);
    listen(root);
    return root;
  };
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function play(this: HTMLMediaElement) {
    // Anything else as `this` is the native method's error to throw.
    if (this instanceof HTMLMediaElement) track(this);
    return nativePlay.call(this);
  };
  // `new Audio(url)` with `autoplay` plays without a call to `play`.
  window.Audio = new Proxy(window.Audio, {
    construct(target, args, newTarget) {
      const el: HTMLAudioElement = Reflect.construct(target, args, newTarget);
      track(el);
      return el;
    },
  });

  const NativeAudioContext = window.AudioContext;
  if (NativeAudioContext) {
    const nativeResume = NativeAudioContext.prototype.resume;
    NativeAudioContext.prototype.resume = function resume(this: AudioContext) {
      contexts.add(this);
      if (muted) {
        suspendedByUs.add(this);
        return Promise.resolve();
      }
      return nativeResume.call(this);
    };
    window.AudioContext = class extends NativeAudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        contexts.add(this);
        // Without an autoplay restriction a new context starts running on its
        // own, after construction: catch every switch to running.
        this.addEventListener('statechange', () => holdContext(this));
        holdContext(this);
      }
    };
  }

  window.__funnyAudio = {
    state: () => ({
      muted,
      contexts: [...contexts].map((ctx) => ctx.state),
      media: mediaElements().map((el) => ({
        muted: el.muted,
        paused: el.paused,
      })),
    }),
    set(next: boolean) {
      muted = next;
      for (const el of mediaElements()) {
        if (muted) holdElement(el);
        else if (mutedByUs.has(el)) {
          el.muted = false;
          mutedByUs.delete(el);
        }
      }
      for (const ctx of contexts) {
        if (muted) holdContext(ctx);
        else if (suspendedByUs.has(ctx)) {
          suspendedByUs.delete(ctx);
          void ctx.resume();
        }
      }
    },
  };
}

/** The hook as a document script, holding `muted` from the document's start. */
function hookScript(muted: boolean): string {
  return `(${audioHook.toString()})(${muted});`;
}

/**
 * Apply `muted` to the loaded documents: the main one directly, and the
 * same-origin frames through their own realm. A cross-origin frame runs in
 * another process and gets the same expression through `setFrameScript`.
 */
function applyExpression(muted: boolean): string {
  return `(() => {
    const hook = ${JSON.stringify(hookScript(muted))};
    const apply = (w) => {
      try {
        if (!w.__funnyAudio) w.eval(hook);
        w.__funnyAudio.set(${muted});
        for (let i = 0; i < w.frames.length; i++) apply(w.frames[i]);
      } catch {}
    };
    ${hookScript(muted)}
    window.__funnyAudio.set(${muted});
    for (let i = 0; i < window.frames.length; i++) apply(window.frames[i]);
  })()`;
}

/** What a CDP page client needs to run a script in the page's documents. */
export interface CdpScriptClient {
  addInitScript(source: string): Promise<string>;
  execute(expression: string): Promise<EvaluatedValue>;
}

/** What a CDP page client needs for page audio. */
export type CdpAudioClient = CdpScriptClient &
  Pick<ChromeSession, 'removeInitScript' | 'setFrameScript' | 'setTabMuted'>;

const initScripts = new WeakMap<CdpAudioClient, string>();

/**
 * Hold a page at `muted` through its CDP client. The desktop app mutes the tab
 * itself. Elsewhere the hook does: the init script of the new
 * documents is replaced by one with the new state (an init script is fixed
 * when added), and the loaded documents are set at once.
 */
export async function applyCdpPageAudio(
  client: CdpAudioClient,
  muted: boolean,
  host: BrowserSessionHostKind,
): Promise<void> {
  if (host === 'embedded' && (await client.setTabMuted(muted))) return;
  const previous = initScripts.get(client);
  if (previous) await client.removeInitScript(previous).catch(() => {});
  initScripts.set(client, await client.addInitScript(hookScript(muted)));
  await client.execute(applyExpression(muted)).catch(() => {
    /* navigating; the init script applies the state */
  });
  // A desktop app too old to mute its tab: its relay cannot follow frames either.
  if (host === 'embedded') return;
  const frames = await client.setFrameScript(applyExpression(muted));
  if (frames.isErr()) {
    log.warn('Could not set the audio of cross-origin frames', {
      namespace: 'browser-page-audio',
      error: frames.error.message,
    });
  }
}
