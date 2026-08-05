import { z } from 'zod';
import type { PoolTicket } from '@slotforge/engine-core';

/**
 * Binary ticket table.
 *
 * A 10^6-ticket pool of fully materialised `RoundScenario` JSON would be
 * ~500 MB. The scenario is a pure function of the seed, so a ticket needs only
 * the seed plus the win it is claimed to produce — 40 bytes — and the claim is
 * checked by replay on every draw (ADR-0007). 10^6 tickets = 40 MB.
 *
 * Layout (little-endian):
 *   0   8   magic "SFPOOL01"
 *   8   4   ticketCount   uint32
 *   12  2   recordBytes   uint16
 *   14  2   reserved
 *   16  ..  ticketCount records of `recordBytes`:
 *             0  32  seed (raw 256-bit state, i.e. the 64-hex seed decoded)
 *             32  4  win in minor units, uint32
 *             36  1  flags: bit0 feature entered, bit1 cap applied
 *             37  3  reserved
 */
export const POOL_MAGIC = 'SFPOOL01';
export const POOL_HEADER_BYTES = 16;
export const POOL_RECORD_BYTES = 40;
export const POOL_FORMAT_VERSION = 'slotforge-pool/1' as const;

export const FLAG_FEATURE = 1;
export const FLAG_CAPPED = 2;

export interface TicketRecord extends PoolTicket {
  readonly featureEntered: boolean;
  readonly capped: boolean;
}

export class PoolFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoolFormatError';
  }
}

function seedToBytes(seed: string, out: Uint8Array, offset: number): void {
  for (let i = 0; i < 32; i++) {
    out[offset + i] = Number.parseInt(seed.slice(i * 2, i * 2 + 2), 16);
  }
}

function seedFromBytes(bytes: Uint8Array, offset: number): string {
  let seed = '';
  for (let i = 0; i < 32; i++) {
    seed += (bytes[offset + i] ?? 0).toString(16).padStart(2, '0');
  }
  return seed;
}

export function encodeTickets(tickets: readonly TicketRecord[]): Uint8Array {
  const buffer = new Uint8Array(POOL_HEADER_BYTES + tickets.length * POOL_RECORD_BYTES);
  const view = new DataView(buffer.buffer);

  for (let i = 0; i < POOL_MAGIC.length; i++) buffer[i] = POOL_MAGIC.charCodeAt(i);
  view.setUint32(8, tickets.length, true);
  view.setUint16(12, POOL_RECORD_BYTES, true);

  tickets.forEach((ticket, index) => {
    const at = POOL_HEADER_BYTES + index * POOL_RECORD_BYTES;
    seedToBytes(ticket.seed, buffer, at);
    view.setUint32(at + 32, ticket.win, true);
    buffer[at + 36] =
      (ticket.featureEntered ? FLAG_FEATURE : 0) | (ticket.capped ? FLAG_CAPPED : 0);
  });

  return buffer;
}

export function decodeTickets(buffer: Uint8Array): TicketRecord[] {
  if (buffer.length < POOL_HEADER_BYTES) {
    throw new PoolFormatError(`ticket table is truncated (${String(buffer.length)} bytes)`);
  }
  const magic = String.fromCharCode(...buffer.slice(0, 8));
  if (magic !== POOL_MAGIC) {
    throw new PoolFormatError(`bad magic ${JSON.stringify(magic)} — not a SlotForge pool`);
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = view.getUint32(8, true);
  const recordBytes = view.getUint16(12, true);
  if (recordBytes !== POOL_RECORD_BYTES) {
    throw new PoolFormatError(
      `record size ${String(recordBytes)} does not match this build's ${String(POOL_RECORD_BYTES)}`,
    );
  }

  const expected = POOL_HEADER_BYTES + count * recordBytes;
  if (buffer.length !== expected) {
    throw new PoolFormatError(
      `ticket table claims ${String(count)} tickets (${String(expected)} bytes) but is ${String(buffer.length)} bytes`,
    );
  }

  const tickets: TicketRecord[] = [];
  for (let index = 0; index < count; index++) {
    const at = POOL_HEADER_BYTES + index * recordBytes;
    const flags = buffer[at + 36] ?? 0;
    tickets.push({
      seed: seedFromBytes(buffer, at),
      win: view.getUint32(at + 32, true),
      featureEntered: (flags & FLAG_FEATURE) !== 0,
      capped: (flags & FLAG_CAPPED) !== 0,
    });
  }
  return tickets;
}

/* ---------------------------------------------------------------- manifest */

export const PoolManifestSchema = z.strictObject({
  formatVersion: z.literal(POOL_FORMAT_VERSION),
  poolId: z.string().min(1),
  gameId: z.string().min(1),
  rtpConfigId: z.string().min(1),
  /** Binds the pool to the exact spec it was generated from. */
  specHash: z.string().regex(/^[0-9a-f]{64}$/),
  roundScenarioContract: z.string().min(1),

  ticketCount: z.int().min(1),
  recordBytes: z.int().min(1),
  ticketsFile: z.string().min(1),
  /** SHA-256 of the ticket table. One flipped byte changes this. */
  ticketsSha256: z.string().regex(/^[0-9a-f]{64}$/),

  generation: z.strictObject({
    baseSeed: z.string().min(1),
    shardCount: z.int().min(1),
    engineVersion: z.string().min(1),
    /** Tickets swapped to land the pool on its RTP target. */
    replacements: z.int().min(0),
  }),

  aggregate: z.strictObject({
    totalBetMinor: z.string().regex(/^\d+$/),
    totalWinMinor: z.string().regex(/^\d+$/),
    rtpBps: z.number(),
    hitRate: z.number().min(0).max(1),
    featureTickets: z.int().min(0),
    cappedTickets: z.int().min(0),
    maxWinMinor: z.int().min(0),
    maxWinX: z.number().min(0),
  }),
});

export type PoolManifestBody = z.infer<typeof PoolManifestSchema>;

/** A manifest plus the hash that seals it. */
export const SealedPoolManifestSchema = PoolManifestSchema.extend({
  /** SHA-256 over the canonical manifest with this field removed. */
  poolHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export type PoolManifest = z.infer<typeof SealedPoolManifestSchema>;
