/**
 * How a prompt becomes the input of the difficulty classifier and its output a
 * probability, as the model card of `Bitropy/prompt-difficulty-router-small`
 * asks: the model was trained and calibrated on exactly this window.
 */

/** The isotonic calibration the model ships: raw scores `x`, sorted, and their `y`. */
export interface Calibration {
  x: number[];
  y: number[];
}

const BOS = 2;
const EOS = 1;
const WINDOW = 126;

/** The first and last 63 tokens of a prompt, between its start and end marks. */
export function classifierWindow(ids: readonly number[]): number[] {
  const half = WINDOW / 2;
  const core = ids.length <= WINDOW ? ids : [...ids.slice(0, half), ...ids.slice(-half)];
  return [BOS, ...core, EOS];
}

/** The calibrated probability of a raw score: linear between the two nearest points. */
export function calibrate(raw: number, { x, y }: Calibration): number {
  const next = x.findIndex((point) => point >= raw);
  if (next === -1) return y.at(-1) ?? raw;
  const upperX = x[next] ?? raw;
  const upperY = y[next] ?? raw;
  if (next === 0) return upperY;
  const lowerX = x[next - 1] ?? upperX;
  const lowerY = y[next - 1] ?? upperY;
  if (upperX === lowerX) return upperY;
  return lowerY + ((raw - lowerX) / (upperX - lowerX)) * (upperY - lowerY);
}
