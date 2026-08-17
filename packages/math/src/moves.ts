import type { PaytableEntry, ReelSlotSpec } from '@slotforge/spec';
import type { TiltModel } from './strips';

/**
 * One rung of the value ladder: a pair of symbols adjacent in value, whose swap
 * is the smallest meaningful change you can make to a strip.
 *
 * Why adjacency matters: a cheapest-to-dearest swap moves RTP ~20 bps on
 * `classic-5x3` — four times the tolerance — so a search built on those steps
 * cannot land inside the band it is aiming at. Adjacent rungs move ~0.65 bps.
 */
export interface LadderStep {
  readonly cheaper: string;
  readonly dearer: string;
  /** Value gap — proxy for how big a single swap's RTP effect will be. */
  readonly gap: number;
}

function payoutSignature(entry: PaytableEntry | undefined): string {
  if (!entry) return '';
  return Object.entries(entry.payouts)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([k, v]) => `${k}:${String(v)}`)
    .join(',');
}

/**
 * Adjacent pairs on the value ladder, smallest gap first. Pairs whose paytables
 * are identical are dropped — swapping J for Q when they pay the same moves
 * nothing at all.
 */
export function valueLadder(spec: ReelSlotSpec, model: TiltModel): LadderStep[] {
  const byValue = [...model.tunable].sort(
    (a, b) => (model.value.get(a) ?? 0) - (model.value.get(b) ?? 0),
  );
  const signature = new Map(
    spec.paytable.map((entry) => [entry.symbolId, payoutSignature(entry)] as const),
  );

  const steps: LadderStep[] = [];
  for (let i = 0; i < byValue.length - 1; i++) {
    const cheaper = byValue[i];
    const dearer = byValue[i + 1];
    if (!cheaper || !dearer) continue;
    if (signature.get(cheaper) === signature.get(dearer)) continue;
    steps.push({
      cheaper,
      dearer,
      gap: (model.value.get(dearer) ?? 0) - (model.value.get(cheaper) ?? 0),
    });
  }
  return steps.sort((a, b) => a.gap - b.gap);
}

/**
 * Replaces one cell of `from` with `to`, choosing the occurrence nearest the
 * middle of the strip so repeated edits do not pile up at one end.
 *
 * Edits the strip array **in place** rather than rebuilding it from counts:
 * strip order is part of the maths (ADR-0008), so a rebuild would silently
 * discard every earlier fine adjustment.
 *
 * Returns null when the reel has no spare cell of `from`.
 */
export function swapCell(strip: readonly string[], from: string, to: string): string[] | null {
  const positions: number[] = [];
  for (let i = 0; i < strip.length; i++) if (strip[i] === from) positions.push(i);
  if (positions.length <= 1) return null;

  const middle = strip.length / 2;
  let bestIndex = positions[0] ?? 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const position of positions) {
    const d = Math.abs(position - middle);
    if (d < bestDistance) {
      bestDistance = d;
      bestIndex = position;
    }
  }
  const next = [...strip];
  next[bestIndex] = to;
  return next;
}
