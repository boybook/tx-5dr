import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const OAUTH_STATE_COOKIE = 'tx5dr_oauth_state';
export const OAUTH_PENDING_COOKIE = 'tx5dr_oauth_pending';
export const OAUTH_COOKIE_TTL_MS = 10 * 60_000;

export interface OAuthAuthorizationState {
  providerId: string;
  mode: 'login' | 'bind';
  redirectUri: string;
  tokenId?: string;
  codeVerifier: string;
  nonce: string;
  state: string;
  createdAt: number;
  expiresAt: number;
}

export interface OAuthPendingLink {
  providerId: string;
  providerName: string;
  identity: {
    providerId: string;
    issuer: string;
    subject: string;
    displayName?: string;
    email?: string;
  };
  createdAt: number;
  expiresAt: number;
}

function deriveKey(secret: string, purpose: string): Buffer {
  return createHash('sha256').update(`tx5dr:${purpose}:`).update(secret).digest();
}

export function sealOAuthCookie(value: unknown, secret: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret, purpose), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map(part => part.toString('base64url')).join('.');
}

export function openOAuthCookie<T>(value: string | undefined, secret: string, purpose: string): T | null {
  if (!value) return null;
  try {
    const [ivText, tagText, ciphertextText] = value.split('.');
    if (!ivText || !tagText || !ciphertextText) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveKey(secret, purpose),
      Buffer.from(ivText, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertextText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plaintext) as T;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
