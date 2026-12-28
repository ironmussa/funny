import { useMemo } from 'react';
import { encode } from 'uqr';

/** The quiet zone a reader needs around the code, in modules. */
const QUIET_ZONE = 4;

/**
 * A QR code as an SVG, made here: its text never leaves the page. Dark on a
 * white plate in every theme, because phone cameras read an inverted one badly.
 */
export function QrCode({ text, label, testId }: { text: string; label: string; testId: string }) {
  const { size, path } = useMemo(() => {
    const { data, size: modules } = encode(text, { ecc: 'M', border: QUIET_ZONE });
    const dark = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')));
    return { size: modules, path: dark.join('') };
  }, [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="size-56 shrink-0 rounded-md bg-white [shape-rendering:crispEdges]"
      data-testid={testId}
    >
      <path d={path} className="fill-black" />
    </svg>
  );
}
