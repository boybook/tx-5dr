import { createHash, randomBytes } from 'node:crypto';

export const OAUTH_STATE_TTL_MS = 10 * 60_000;
export const MAX_OUTSTANDING_OAUTH_STATES = 256;
export const OAUTH_PENDING_LINK_TTL_MS = 10 * 60_000;
export const MAX_OUTSTANDING_PENDING_LINKS = 128;

export interface OAuthAuthorizationState {
  providerId: string;
  mode: 'login' | 'bind';
  redirectUri: string;
  tokenId?: string;
  codeVerifier?: string;
  nonce?: string;
  createdAt: number;
  expiresAt: number;
}

export interface OAuthPendingLink {
  providerId: string;
  providerName: string;
  identity: {
    providerId: string;
    subject: string;
    displayName?: string;
    email?: string;
  };
  createdAt: number;
  expiresAt: number;
}

interface TimedRecord<T> {
  value: T;
  expiresAt: number;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

class ExpiringTokenStore<T> {
  private readonly records = new Map<string, TimedRecord<T>>();

  constructor(
    private readonly prefix: string,
    private readonly ttlMs: number,
    private readonly maxOutstanding: number,
  ) {}

  create(value: T, now = Date.now()): { token: string; expiresAt: number } {
    this.pruneExpired(now);
    if (this.records.size >= this.maxOutstanding) {
      throw new Error('Too many outstanding OAuth requests');
    }
    const token = `${this.prefix}_${randomBytes(32).toString('base64url')}`;
    const expiresAt = now + this.ttlMs;
    this.records.set(digest(token), { value, expiresAt });
    return { token, expiresAt };
  }

  /** Read a record without consuming it; expired records are discarded. */
  get(token: string, now = Date.now()): T | null {
    const key = digest(token);
    const record = this.records.get(key);
    if (!record) return null;
    if (record.expiresAt <= now) {
      this.records.delete(key);
      return null;
    }
    return record.value;
  }

  /** Single-use read: the record is removed before any caller validation. */
  consume(token: string, now = Date.now()): T | null {
    const key = digest(token);
    const record = this.records.get(key);
    if (!record) return null;
    this.records.delete(key);
    if (record.expiresAt <= now) return null;
    return record.value;
  }

  clear(): void {
    this.records.clear();
  }

  private pruneExpired(now: number): void {
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key);
    }
  }
}

export class OAuthStateStore {
  private readonly store = new ExpiringTokenStore<OAuthAuthorizationState>(
    'txdr_oauth_state',
    OAUTH_STATE_TTL_MS,
    MAX_OUTSTANDING_OAUTH_STATES,
  );

  create(value: Omit<OAuthAuthorizationState, 'createdAt' | 'expiresAt'>, now = Date.now()): { state: string; expiresAt: number } {
    const expiresAt = now + OAUTH_STATE_TTL_MS;
    const { token, expiresAt: storedExpiresAt } = this.store.create({ ...value, createdAt: now, expiresAt }, now);
    return { state: token, expiresAt: storedExpiresAt };
  }

  consume(state: string, now = Date.now()): OAuthAuthorizationState | null {
    return this.store.consume(state, now);
  }

  clear(): void {
    this.store.clear();
  }
}

export class OAuthPendingLinkStore {
  private readonly store = new ExpiringTokenStore<OAuthPendingLink>(
    'txdr_oauth_pending',
    OAUTH_PENDING_LINK_TTL_MS,
    MAX_OUTSTANDING_PENDING_LINKS,
  );

  create(value: Omit<OAuthPendingLink, 'createdAt' | 'expiresAt'>, now = Date.now()): { ticket: string; expiresAt: number } {
    const expiresAt = now + OAUTH_PENDING_LINK_TTL_MS;
    const { token, expiresAt: storedExpiresAt } = this.store.create({ ...value, createdAt: now, expiresAt }, now);
    return { ticket: token, expiresAt: storedExpiresAt };
  }

  get(ticket: string, now = Date.now()): OAuthPendingLink | null {
    return this.store.get(ticket, now);
  }

  consume(ticket: string, now = Date.now()): OAuthPendingLink | null {
    return this.store.consume(ticket, now);
  }

  clear(): void {
    this.store.clear();
  }
}
