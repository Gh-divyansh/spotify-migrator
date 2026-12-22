import { timingSafeEqual } from 'node:crypto';
import type { AccountRole } from '@spotify-migrator/spotify';

export interface OAuthStateEntry {
  role: AccountRole;
  codeVerifier: string;
  createdAt: number;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 100;

/**
 * shortcut: in-memory OAuth CSRF state store (10m TTL, single-use);
 * move to SQLite if running multiple API worker processes.
 */
export class OAuthStateStore {
  private readonly entries = new Map<string, OAuthStateEntry>();
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(options: { ttlMs?: number; nowFn?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.nowFn = options.nowFn ?? Date.now;
  }

  set(state: string, role: AccountRole, codeVerifier: string): void {
    this.pruneExpired();

    if (this.entries.size >= MAX_PENDING_STATES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    const now = this.nowFn();
    this.entries.set(state, {
      role,
      codeVerifier,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    });
  }

  consume(candidateState: string): OAuthStateEntry | null {
    this.pruneExpired();
    if (!candidateState) return null;

    const candidateBuf = Buffer.from(candidateState, 'utf8');
    let matchedKey: string | null = null;

    for (const storedKey of this.entries.keys()) {
      const storedBuf = Buffer.from(storedKey, 'utf8');
      if (
        storedBuf.length === candidateBuf.length &&
        timingSafeEqual(storedBuf, candidateBuf)
      ) {
        matchedKey = storedKey;
      }
    }

    if (matchedKey === null) {
      return null;
    }

    const entry = this.entries.get(matchedKey) ?? null;
    this.entries.delete(matchedKey);
    if (!entry || entry.expiresAt <= this.nowFn()) {
      return null;
    }
    return entry;
  }

  private pruneExpired(): void {
    const now = this.nowFn();
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}
