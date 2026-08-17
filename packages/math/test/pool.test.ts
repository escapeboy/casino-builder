import { describe, expect, it } from 'vitest';
import {
  PoolExhaustedError,
  PoolIntegrityError,
  PoolSource,
  compileRound,
  createRng,
} from '@slotforge/engine-core';
import { asReelSlot, parseGameSpec, type ReelSlotSpec } from '@slotforge/spec';
import classicJson from '../../../examples/classic-5x3.json';
import {
  POOL_HEADER_BYTES,
  POOL_RECORD_BYTES,
  PoolFormatError,
  decodeTickets,
  encodeTickets,
  type TicketRecord,
} from '../src/pool/format';
import { generatePool, sealManifest } from '../src/pool/generate';
import { sha256Hex } from '../src/hash';
import { formatPoolGateReport, runPoolGates } from '../src/pool/gates';

const SPEC: ReelSlotSpec = asReelSlot(parseGameSpec(classicJson));
const CONFIG = 'standard-9650';
const GAME = compileRound(SPEC, CONFIG);
const SIZE = 20_000;

// Generated once — it is the fixture every test below inspects.
const POOL = generatePool({
  spec: SPEC,
  rtpConfigId: CONFIG,
  poolId: 'test-pool',
  ticketCount: SIZE,
});

function tamperTickets(offset: number): Uint8Array {
  const copy = new Uint8Array(POOL.ticketBytes);
  copy[offset] = (copy[offset] ?? 0) ^ 0x01;
  return copy;
}

describe('ticket table format', () => {
  it('round-trips tickets exactly', () => {
    const tickets: TicketRecord[] = [
      { seed: 'a'.repeat(64), win: 0, featureEntered: false, capped: false },
      { seed: '0123456789abcdef'.repeat(4), win: 123_456, featureEntered: true, capped: false },
      { seed: 'f'.repeat(64), win: 4_294_967_295, featureEntered: true, capped: true },
    ];
    expect(decodeTickets(encodeTickets(tickets))).toEqual(tickets);
  });

  it('sizes the table predictably', () => {
    expect(POOL.ticketBytes.length).toBe(POOL_HEADER_BYTES + SIZE * POOL_RECORD_BYTES);
  });

  it('rejects a table that is not a SlotForge pool', () => {
    const bogus = new Uint8Array(POOL_HEADER_BYTES + POOL_RECORD_BYTES);
    expect(() => decodeTickets(bogus)).toThrow(PoolFormatError);
  });

  it('rejects a truncated table', () => {
    expect(() => decodeTickets(POOL.ticketBytes.slice(0, 512))).toThrow(/truncated|bytes/);
  });
});

describe('pool generation', () => {
  it('produces a sealed, schema-valid manifest', () => {
    expect(POOL.manifest.ticketCount).toBe(SIZE);
    expect(POOL.manifest.poolHash).toMatch(/^[0-9a-f]{64}$/);
    expect(POOL.manifest.gameId).toBe('classic-5x3');
    expect(POOL.manifest.rtpConfigId).toBe(CONFIG);
  });

  it('lands the aggregate on target by construction, not by luck', () => {
    // A 20k-ticket *sample* would sit tens of bps off; a constructed pool does not.
    expect(Math.abs(POOL.manifest.aggregate.rtpBps - 9650)).toBeLessThanOrEqual(5);
    expect(POOL.manifest.generation.replacements).toBeGreaterThan(0);
  });

  it('is reproducible from its base seed', () => {
    const again = generatePool({
      spec: SPEC,
      rtpConfigId: CONFIG,
      poolId: 'test-pool',
      ticketCount: SIZE,
    });
    expect(again.manifest.poolHash).toBe(POOL.manifest.poolHash);
    expect(again.manifest.ticketsSha256).toBe(POOL.manifest.ticketsSha256);
  });

  it('changes its hash when the pool id changes', () => {
    const other = generatePool({
      spec: SPEC,
      rtpConfigId: CONFIG,
      poolId: 'other-pool',
      ticketCount: 2_000,
    });
    expect(other.manifest.poolHash).not.toBe(POOL.manifest.poolHash);
  });
});

describe('pool gates', () => {
  it('pass on a freshly generated pool', () => {
    const report = runPoolGates({
      spec: SPEC,
      manifest: POOL.manifest,
      ticketBytes: POOL.ticketBytes,
    });
    expect(report.ok, formatPoolGateReport(report)).toBe(true);
    expect(report.checks.map((c) => c.check)).toEqual([
      'manifest-schema',
      'manifest-seal',
      'tickets-hash',
      'spec-binding',
      'tickets-decode',
      'ticket-uniqueness',
      'ticket-replay',
      'aggregate-reproduces',
      'aggregate-rtp',
      'max-win-presence',
      'max-win-cap',
      'manifest-stats',
    ]);
  });

  it('catch a single flipped byte in the ticket table', () => {
    // Flip a byte inside the first ticket's seed.
    const report = runPoolGates({
      spec: SPEC,
      manifest: POOL.manifest,
      ticketBytes: tamperTickets(POOL_HEADER_BYTES + 3),
    });
    expect(report.ok).toBe(false);
    const failed = report.checks.filter((c) => !c.ok).map((c) => c.check);
    expect(failed).toContain('tickets-hash');
  });

  it('catch a tampered win amount, even by replay alone', () => {
    // Change ticket 0's recorded win without touching its seed.
    const copy = new Uint8Array(POOL.ticketBytes);
    const winOffset = POOL_HEADER_BYTES + 32;
    copy[winOffset] = (copy[winOffset] ?? 0) ^ 0xff;

    // Re-seal a manifest around the tampered table so the hash checks pass and
    // only the replay can catch it — this is the case a hash-only pool misses.
    const { poolHash: _drop, ...body } = POOL.manifest;
    const resealed = sealManifest({
      ...body,
      ticketsSha256: sha256Hex(copy),
    });

    const report = runPoolGates({ spec: SPEC, manifest: resealed, ticketBytes: copy });
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.check)).toContain('ticket-replay');
  });

  it('catch a tampered manifest', () => {
    const report = runPoolGates({
      spec: SPEC,
      manifest: { ...POOL.manifest, ticketCount: SIZE + 1 },
      ticketBytes: POOL.ticketBytes,
    });
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.check)).toContain('manifest-seal');
  });

  it('catch a pool bound to a different spec', () => {
    const otherSpec: ReelSlotSpec = {
      ...SPEC,
      name: `${SPEC.name} (edited)`,
    };
    const report = runPoolGates({
      spec: otherSpec,
      manifest: POOL.manifest,
      ticketBytes: POOL.ticketBytes,
    });
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.check)).toContain('spec-binding');
  });

  it('catch duplicate tickets', () => {
    const tickets = decodeTickets(POOL.ticketBytes);
    const first = tickets[0]!;
    tickets[1] = { ...first };
    const bytes = encodeTickets(tickets);
    const { poolHash: _drop, ...body } = POOL.manifest;
    const resealed = sealManifest({ ...body, ticketsSha256: sha256Hex(bytes) });

    const report = runPoolGates({ spec: SPEC, manifest: resealed, ticketBytes: bytes });
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.check)).toContain('ticket-uniqueness');
  });
});

describe('PoolSource', () => {
  const descriptor = {
    poolId: POOL.manifest.poolId,
    poolHash: POOL.manifest.poolHash,
    gameId: POOL.manifest.gameId,
    rtpConfigId: POOL.manifest.rtpConfigId,
    tickets: POOL.tickets,
  };

  it('stamps pool provenance on every scenario', () => {
    const source = new PoolSource({ game: GAME, pool: descriptor });
    const round = source.nextRound();
    expect(round.provenance).toEqual({
      mode: 'pool',
      poolId: 'test-pool',
      ticketIndex: 0,
      poolHash: POOL.manifest.poolHash,
    });
    expect(round.roundId).toBe('test-pool-0');
  });

  it('materialises exactly what the seed determines', () => {
    const source = new PoolSource({ game: GAME, pool: descriptor });
    const drawn = source.drawAt(42);
    const seed = POOL.tickets[42]!.seed;
    const replayed = GAME.playRound(createRng(seed), {
      roundId: drawn.roundId,
      provenance: drawn.provenance,
    });
    expect(drawn.steps).toEqual(replayed.steps);
    expect(drawn.totals).toEqual(replayed.totals);
  });

  it('draws in a deterministic shuffled order when given a draw seed', () => {
    const a = new PoolSource({ game: GAME, pool: descriptor, drawSeed: 'f'.repeat(64) });
    const b = new PoolSource({ game: GAME, pool: descriptor, drawSeed: 'f'.repeat(64) });
    const sequential = new PoolSource({ game: GAME, pool: descriptor });

    const orderA = Array.from({ length: 30 }, () => a.nextRound().provenance);
    const orderB = Array.from({ length: 30 }, () => b.nextRound().provenance);
    const orderS = Array.from({ length: 30 }, () => sequential.nextRound().provenance);

    expect(orderB).toEqual(orderA);
    expect(orderA).not.toEqual(orderS);
  });

  it('draws without replacement and then reports exhaustion', () => {
    const small = {
      ...descriptor,
      tickets: POOL.tickets.slice(0, 5),
    };
    const source = new PoolSource({ game: GAME, pool: small });
    const indices = Array.from({ length: 5 }, () => {
      const p = source.nextRound().provenance;
      return p.mode === 'pool' ? p.ticketIndex : -1;
    });
    expect(new Set(indices).size).toBe(5);
    expect(source.remaining).toBe(0);
    expect(() => source.nextRound()).toThrow(PoolExhaustedError);
  });

  it('recycles when asked', () => {
    const small = { ...descriptor, tickets: POOL.tickets.slice(0, 3) };
    const source = new PoolSource({ game: GAME, pool: small, recycle: true });
    for (let i = 0; i < 10; i++) expect(() => source.nextRound()).not.toThrow();
  });

  it('refuses a ticket whose recorded win is a lie', () => {
    const lying = {
      ...descriptor,
      tickets: POOL.tickets.map((t, i) => (i === 0 ? { ...t, win: t.win + 1 } : t)),
    };
    const source = new PoolSource({ game: GAME, pool: lying });
    expect(() => source.drawAt(0)).toThrow(PoolIntegrityError);
  });

  it('rejects an out-of-range index', () => {
    const source = new PoolSource({ game: GAME, pool: descriptor });
    expect(() => source.drawAt(SIZE)).toThrow(RangeError);
  });
});
