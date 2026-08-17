import { PoolSource, compileRound, type PoolDescriptor } from '@slotforge/engine-core';
import { canonicalJson, rtpTargetOf, type GameSpec } from '@slotforge/spec';
import { hashSpec, sha256Hex } from '../hash';
import { withinTolerance } from '../metrics';
import {
  POOL_FORMAT_VERSION,
  SealedPoolManifestSchema,
  decodeTickets,
  type PoolManifest,
  type TicketRecord,
} from './format';

export interface PoolGateCheck {
  readonly check: string;
  readonly ok: boolean;
  readonly detail: string;
  /** Populated on failure, in the shape the S8 self-healing loop consumes. */
  readonly expected?: string;
  readonly actual?: string;
}

export interface PoolGateReport {
  readonly poolId: string;
  readonly ok: boolean;
  readonly checks: readonly PoolGateCheck[];
}

export interface PoolGateInput {
  readonly spec: GameSpec;
  readonly manifest: unknown;
  readonly ticketBytes: Uint8Array;
  /**
   * Minimum top win the pool must contain, as a multiple of total bet.
   * A pool that never pays anything substantial is technically in-RTP and
   * commercially dead; this is the sanity floor.
   */
  readonly minTopWinX?: number;
}

const ok = (check: string, detail: string): PoolGateCheck => ({ check, ok: true, detail });
const bad = (check: string, detail: string, expected: string, actual: string): PoolGateCheck => ({
  check,
  ok: false,
  detail,
  expected,
  actual,
});

/**
 * Runs every pool gate. All checks run even after one fails — a pool with three
 * problems should report three, not the first one.
 */
export function runPoolGates(input: PoolGateInput): PoolGateReport {
  const checks: PoolGateCheck[] = [];
  const minTopWinX = input.minTopWinX ?? 20;

  /* ---------------------------------------------------------- manifest */

  const parsed = SealedPoolManifestSchema.safeParse(input.manifest);
  if (!parsed.success) {
    return {
      poolId: 'unknown',
      ok: false,
      checks: [
        bad(
          'manifest-schema',
          'the pool manifest is not a valid manifest',
          `a ${POOL_FORMAT_VERSION} manifest`,
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      ],
    };
  }
  const manifest: PoolManifest = parsed.data;
  checks.push(ok('manifest-schema', `manifest validates as ${manifest.formatVersion}`));

  /* ------------------------------------------------------ hash integrity */

  const { poolHash, ...body } = manifest;
  const recomputedPoolHash = sha256Hex(canonicalJson(body));
  checks.push(
    recomputedPoolHash === poolHash
      ? ok('manifest-seal', 'poolHash matches the canonical manifest')
      : bad(
          'manifest-seal',
          'the manifest has been altered since it was sealed',
          poolHash,
          recomputedPoolHash,
        ),
  );

  const recomputedTicketsHash = sha256Hex(input.ticketBytes);
  checks.push(
    recomputedTicketsHash === manifest.ticketsSha256
      ? ok('tickets-hash', `ticket table hash matches (${String(input.ticketBytes.length)} bytes)`)
      : bad(
          'tickets-hash',
          'the ticket table does not match the hash the manifest seals',
          manifest.ticketsSha256,
          recomputedTicketsHash,
        ),
  );

  /* ------------------------------------------------------ spec binding */

  const specHash = hashSpec(input.spec);
  checks.push(
    specHash === manifest.specHash
      ? ok('spec-binding', 'the pool was generated from this exact spec')
      : bad(
          'spec-binding',
          'this pool belongs to a different spec — replaying it would produce different outcomes',
          manifest.specHash,
          specHash,
        ),
  );

  /* ----------------------------------------------------------- decode */

  let tickets: TicketRecord[];
  try {
    tickets = decodeTickets(input.ticketBytes);
  } catch (error) {
    checks.push(
      bad(
        'tickets-decode',
        'the ticket table could not be decoded',
        'a well-formed ticket table',
        error instanceof Error ? error.message : String(error),
      ),
    );
    return { poolId: manifest.poolId, ok: false, checks };
  }
  checks.push(
    tickets.length === manifest.ticketCount
      ? ok('tickets-decode', `${String(tickets.length)} tickets decoded`)
      : bad(
          'tickets-decode',
          'ticket count disagrees with the manifest',
          String(manifest.ticketCount),
          String(tickets.length),
        ),
  );

  /* ------------------------------------------------------- uniqueness */

  const seen = new Set<string>();
  let duplicates = 0;
  let firstDuplicate = -1;
  for (let i = 0; i < tickets.length; i++) {
    const seed = tickets[i]?.seed ?? '';
    if (seen.has(seed)) {
      duplicates++;
      if (firstDuplicate < 0) firstDuplicate = i;
    } else {
      seen.add(seed);
    }
  }
  checks.push(
    duplicates === 0
      ? ok('ticket-uniqueness', `all ${String(tickets.length)} ticket seeds are distinct`)
      : bad(
          'ticket-uniqueness',
          `duplicate tickets would make some outcomes twice as likely (first at index ${String(firstDuplicate)})`,
          '0 duplicates',
          `${String(duplicates)} duplicates`,
        ),
  );

  /* ------------------------------------- replay: aggregate + integrity */

  // Everything below is game-type agnostic: a pool is a bag of seeds, and
  // replaying one needs a bet, a ceiling and a way to play the seed. What the
  // seed turns into — a spin or a scratch card — the gate never has to know.
  const game = compileRound(input.spec, manifest.rtpConfigId);
  const config = rtpTargetOf(input.spec, manifest.rtpConfigId);
  const descriptor: PoolDescriptor = {
    poolId: manifest.poolId,
    poolHash,
    gameId: manifest.gameId,
    rtpConfigId: manifest.rtpConfigId,
    tickets,
  };
  const source = new PoolSource({ game, pool: descriptor });

  let replayedWin = 0n;
  let replayedHits = 0;
  let replayedFeature = 0;
  let replayedCapped = 0;
  let replayedMaxWin = 0;
  let mismatchAt = -1;
  let mismatchDetail = '';

  for (let i = 0; i < tickets.length; i++) {
    let win: number;
    try {
      const scenario = source.drawAt(i);
      win = scenario.totals.win;
      let feature = false;
      let capped = false;
      for (const step of scenario.steps) {
        if (step.kind === 'feature-enter') feature = true;
        else if (step.kind === 'cap-applied') capped = true;
      }
      if (feature) replayedFeature++;
      if (capped) replayedCapped++;
    } catch (error) {
      mismatchAt = i;
      mismatchDetail = error instanceof Error ? error.message : String(error);
      break;
    }
    replayedWin += BigInt(win);
    if (win > 0) replayedHits++;
    if (win > replayedMaxWin) replayedMaxWin = win;
  }

  if (mismatchAt >= 0) {
    checks.push(
      bad(
        'ticket-replay',
        `ticket ${String(mismatchAt)} does not replay to its recorded win`,
        'every ticket replays to its recorded win',
        mismatchDetail,
      ),
    );
    return { poolId: manifest.poolId, ok: false, checks };
  }
  checks.push(
    ok('ticket-replay', `all ${String(tickets.length)} tickets replay to their recorded win`),
  );

  const replayedBet = BigInt(tickets.length) * BigInt(game.totalBet);
  const manifestWin = BigInt(manifest.aggregate.totalWinMinor);
  checks.push(
    replayedWin === manifestWin && replayedBet.toString() === manifest.aggregate.totalBetMinor
      ? ok(
          'aggregate-reproduces',
          `replaying every ticket reproduces the manifest aggregate exactly (${replayedWin.toString()} minor units)`,
        )
      : bad(
          'aggregate-reproduces',
          'replaying the pool does not reproduce the manifest aggregate',
          `win=${manifest.aggregate.totalWinMinor} bet=${manifest.aggregate.totalBetMinor}`,
          `win=${replayedWin.toString()} bet=${replayedBet.toString()}`,
        ),
  );

  const inTolerance = withinTolerance(
    replayedWin,
    replayedBet,
    config.targetRtpBps,
    config.toleranceBps,
  );
  const measuredBps = replayedBet === 0n ? 0 : Number((replayedWin * 1000000n) / replayedBet) / 100;
  checks.push(
    inTolerance
      ? ok(
          'aggregate-rtp',
          `pool RTP ${(measuredBps / 100).toFixed(3)}% is within ${(config.toleranceBps / 100).toFixed(2)}% of target`,
        )
      : bad(
          'aggregate-rtp',
          'the pool as a whole does not pay the configured return',
          `${(config.targetRtpBps / 100).toFixed(2)}% +/- ${(config.toleranceBps / 100).toFixed(2)}%`,
          `${(measuredBps / 100).toFixed(3)}%`,
        ),
  );

  /* --------------------------------------------------- max win presence */

  const maxWinX = replayedMaxWin / game.totalBet;
  checks.push(
    maxWinX >= minTopWinX
      ? ok('max-win-presence', `top ticket pays ${maxWinX.toFixed(1)}x total bet`)
      : bad(
          'max-win-presence',
          'the pool contains no meaningful top win — every draw is a small win or a loss',
          `at least ${String(minTopWinX)}x total bet`,
          `${maxWinX.toFixed(1)}x`,
        ),
  );

  checks.push(
    replayedMaxWin <= game.maxWin
      ? ok('max-win-cap', `no ticket exceeds the ${String(game.maxWinCapX)}x cap`)
      : bad(
          'max-win-cap',
          'a ticket pays more than the configured cap',
          `<= ${String(game.maxWin)} minor units`,
          `${String(replayedMaxWin)} minor units`,
        ),
  );

  /* ------------------------------------------- manifest stats agreement */

  const statsAgree =
    replayedFeature === manifest.aggregate.featureTickets &&
    replayedCapped === manifest.aggregate.cappedTickets &&
    replayedMaxWin === manifest.aggregate.maxWinMinor &&
    Math.abs(replayedHits / tickets.length - manifest.aggregate.hitRate) < 1e-12;
  checks.push(
    statsAgree
      ? ok('manifest-stats', 'feature/cap/max-win/hit-rate counts match the replay')
      : bad(
          'manifest-stats',
          'the manifest reports statistics the pool does not have',
          `feature=${String(manifest.aggregate.featureTickets)} capped=${String(manifest.aggregate.cappedTickets)} maxWin=${String(manifest.aggregate.maxWinMinor)}`,
          `feature=${String(replayedFeature)} capped=${String(replayedCapped)} maxWin=${String(replayedMaxWin)}`,
        ),
  );

  return {
    poolId: manifest.poolId,
    ok: checks.every((c) => c.ok),
    checks,
  };
}

export function formatPoolGateReport(report: PoolGateReport): string {
  return report.checks
    .map((c) => {
      const head = `${c.ok ? 'PASS' : 'FAIL'}  ${c.check}: ${c.detail}`;
      return c.ok
        ? head
        : `${head}\n        expected: ${c.expected ?? ''}\n        actual:   ${c.actual ?? ''}`;
    })
    .join('\n');
}
