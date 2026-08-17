import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { PoolDescriptor } from '@slotforge/engine-core';
import {
  SealedPoolManifestSchema,
  decodeTickets,
  type PoolManifest,
  type TicketRecord,
} from './format';

export interface LoadedPool {
  readonly manifest: PoolManifest;
  readonly ticketBytes: Uint8Array;
  readonly tickets: TicketRecord[];
  readonly descriptor: PoolDescriptor;
  readonly manifestPath: string;
  readonly ticketsPath: string;
}

/**
 * Reads a pool from disk. Deliberately does **not** verify integrity — that is
 * `runPoolGates`' job, and a loader that silently refused to load a tampered
 * pool would make the tamper-detection gate untestable.
 */
export function loadPool(manifestPath: string): LoadedPool {
  const resolved = resolve(manifestPath);
  const manifest = SealedPoolManifestSchema.parse(
    JSON.parse(readFileSync(resolved, 'utf8')) as unknown,
  );
  const ticketsPath = isAbsolute(manifest.ticketsFile)
    ? manifest.ticketsFile
    : join(dirname(resolved), manifest.ticketsFile);

  const ticketBytes = new Uint8Array(readFileSync(ticketsPath));
  const tickets = decodeTickets(ticketBytes);

  return {
    manifest,
    ticketBytes,
    tickets,
    manifestPath: resolved,
    ticketsPath,
    descriptor: {
      poolId: manifest.poolId,
      poolHash: manifest.poolHash,
      gameId: manifest.gameId,
      rtpConfigId: manifest.rtpConfigId,
      tickets,
    },
  };
}
