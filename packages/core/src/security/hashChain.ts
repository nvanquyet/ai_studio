import { createHash } from 'node:crypto';

/**
 * Tamper-evident audit log. Each entry stores the hash of the previous entry, so editing, removing or reordering any
 * earlier entry breaks every hash after it. The chain proves integrity of what was exported, not who wrote it.
 */
export interface ChainEntry {
  seq: number;
  /** ISO time of the original event (from the activity log), not of the export. */
  at: string;
  /** Opaque event payload, serialised canonically before hashing. */
  event: unknown;
  prev: string;
  hash: string;
}

export const GENESIS = '0'.repeat(64);

/** JSON with sorted keys so the same data always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
}

export function entryHash(seq: number, at: string, event: unknown, prev: string): string {
  return createHash('sha256').update(`${seq}\n${at}\n${canonical(event)}\n${prev}`).digest('hex');
}

/** Append events to a chain (continuing from `tail` when given). */
export function extendChain(events: readonly { at: string; event: unknown }[], tail?: ChainEntry): ChainEntry[] {
  const out: ChainEntry[] = [];
  let prev = tail?.hash ?? GENESIS; let seq = (tail?.seq ?? 0);
  for (const e of events) {
    seq++;
    const hash = entryHash(seq, e.at, e.event, prev);
    out.push({ seq, at: e.at, event: e.event, prev, hash });
    prev = hash;
  }
  return out;
}

export interface ChainVerdict { ok: boolean; entries: number; brokenAt?: number; reason?: string }

/** Verify a chain from its first entry (or from a trusted `anchor` hash/seq when verifying a later segment). */
export function verifyChain(entries: readonly ChainEntry[], anchor?: { seq: number; hash: string }): ChainVerdict {
  let prev = anchor?.hash ?? GENESIS; let seq = anchor?.seq ?? 0;
  for (const e of entries) {
    if (e.seq !== seq + 1) return { ok: false, entries: entries.length, brokenAt: e.seq, reason: `sequence gap: expected ${seq + 1}, found ${e.seq}` };
    if (e.prev !== prev) return { ok: false, entries: entries.length, brokenAt: e.seq, reason: 'previous-hash link broken' };
    if (entryHash(e.seq, e.at, e.event, e.prev) !== e.hash) return { ok: false, entries: entries.length, brokenAt: e.seq, reason: 'entry content does not match its hash' };
    prev = e.hash; seq = e.seq;
  }
  return { ok: true, entries: entries.length };
}
