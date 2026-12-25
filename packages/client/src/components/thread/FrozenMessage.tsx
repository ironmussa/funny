import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { createNearObserver, FrozenViewerContext } from './frozen-message-context';
import { MessageContent } from './MessageContent';

/**
 * Assistant-message content for the frozen viewer. Renders live Sätteri HTML
 * while near the viewport, and once scrolled far away freezes the browser's
 * sanitized markup — dropping the markdown component tree so memory stays
 * bounded by what is visible, not by thread length.
 *
 * The captured HTML is Sätteri output that already passed through DOMPurify, so
 * re-inserting it via `dangerouslySetInnerHTML` adds no
 * XSS surface. Interactivity (copy button, file links) lives on the row chrome
 * and on live rows; a frozen row is offscreen by definition and rehydrates to
 * live React before it can be interacted with. Frozen HTML stays in the DOM, so
 * find-in-page still reaches it.
 *
 * Bootstrap: a row renders live first (even offscreen — `content-visibility`
 * skips its paint), then freezes a couple frames later once its markdown has
 * settled. Rows re-hydrate to live React when they scroll back near.
 *
 * A content change (the message that is streaming) keeps the same live tree:
 * the captured markup belongs to the content it was taken from, so a newer
 * content renders live at once, and the row freezes again only after the
 * content has stopped changing for `REFREEZE_IDLE_MS`. Remounting the markdown
 * tree on every chunk, as a `key={content}` did, cost a full mount per chunk.
 */
const REFREEZE_IDLE_MS = 300;
/**
 * Live media whose state is not in its markup: a pdf.js page canvas, a playing
 * video. Its captured HTML is blank, and rehydrating remounts it, which fetches
 * and draws it again. A message holding one stays live.
 */
const LIVE_MEDIA_SELECTOR = 'canvas, video, audio, iframe';

interface CapturedMarkup {
  /** The content the markup was rendered from. */
  content: string;
  html: string;
  /**
   * The static markup is semantically identical but can have a slightly
   * different box tree. The frozen row keeps the live height so its
   * replacement cannot move the rows that remain in the viewport.
   */
  height: number;
}

export const FrozenMessage = memo(function FrozenMessage({ content }: { content: string }) {
  const ctx = useContext(FrozenViewerContext);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const nearRef = useRef(true);
  const contentRef = useRef(content);
  const capturedRef = useRef<CapturedMarkup | null>(null);
  const settleRef = useRef<() => void>(() => {});
  const [far, setFar] = useState(false);
  // The effects check the ref; the frozen render reads this copy.
  const [captured, setCaptured] = useState<CapturedMarkup | null>(null);

  useLayoutEffect(() => {
    contentRef.current = content;
  }, [content]);

  // One observer subscription for the life of the row, whatever its content.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let markupWatch: MutationObserver | undefined;

    const stopWaitingForMarkup = () => {
      markupWatch?.disconnect();
      markupWatch = undefined;
    };

    // Tries again when the row's DOM changes, which is when its markdown
    // arrives. This was a timer every 16 ms per waiting row: a thread of 380
    // messages ran thousands of timers a second until its markdown compiled.
    const waitForMarkup = (live: HTMLElement) => {
      if (markupWatch) return;
      markupWatch = new MutationObserver(() => {
        stopWaitingForMarkup();
        settle();
      });
      markupWatch.observe(live, { childList: true, subtree: true });
    };

    const settle = () => {
      if (nearRef.current) {
        setFar(false);
        return;
      }
      // Far offscreen: capture the live HTML (if it has rendered) and freeze.
      if (wrapperRef.current?.querySelector(LIVE_MEDIA_SELECTOR)) {
        setFar(false);
        return;
      }
      const current = contentRef.current;
      if (capturedRef.current?.content !== current) {
        const live = wrapperRef.current;
        // Do not freeze the temporary plain-text loading state. Wait for
        // compiler HTML or the explicit safe error state instead.
        if (!live) return;
        if (!live.querySelector('[data-testid="satteri-markdown"], [data-satteri-error]')) {
          waitForMarkup(live);
          return;
        }
        const html = live.innerHTML;
        if (!html || !live.firstElementChild) return;
        const next = { content: current, html, height: live.getBoundingClientRect().height };
        capturedRef.current = next;
        setCaptured(next);
      }
      setFar(true);
    };
    settleRef.current = settle;

    const observeNear = ctx?.observeNear ?? createNearObserver();
    const stopObserving = observeNear(el, (near) => {
      nearRef.current = near;
      settle();
    });

    // Post-mount capture pass: markdown settles within a frame or two (its chunk
    // is prefetched), so an initially-offscreen row can freeze without ever
    // being scrolled to.
    const raf = requestAnimationFrame(() => requestAnimationFrame(settle));

    return () => {
      stopObserving();
      cancelAnimationFrame(raf);
      stopWaitingForMarkup();
      settleRef.current = () => {};
    };
  }, [ctx]);

  // A row that changed while far away freezes again once it stops changing.
  useEffect(() => {
    if (capturedRef.current === null || capturedRef.current.content === content) return;
    const timer = window.setTimeout(() => settleRef.current(), REFREEZE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [content]);

  if (far && captured !== null && captured.content === content) {
    return (
      <div
        ref={wrapperRef}
        data-testid="frozen-message"
        data-frozen="true"
        className="h-[var(--frozen-message-height)]"
        style={{ '--frozen-message-height': `${captured.height}px` }}
        // eslint-disable-next-line react-dom/no-dangerously-set-innerhtml -- sanitized Sätteri output, re-inserted verbatim
        dangerouslySetInnerHTML={{ __html: captured.html }}
      />
    );
  }

  return (
    <div ref={wrapperRef} data-testid="frozen-message" data-frozen="false">
      <MessageContent content={content} githubRefs />
    </div>
  );
});
