import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class TokenCipherError extends Error {}

function key(): Buffer {
  const decoded = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY || '', 'base64');
  if (decoded.length !== 32) {
    throw new TokenCipherError('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  return decoded;
}

export function isTokenCipherConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function isEncryptedToken(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

/**
 * @cc [owner:nareshshah139,label:security] token-sealed-at-rest
 * A third-party token written to the database MUST be sealed with AES-256-GCM under
 * TOKEN_ENCRYPTION_KEY (32 bytes, base64) and stored as `enc:v1:` plus base64 of
 * iv(12) | tag(16) | ciphertext, with a fresh random iv per call. Sealing MUST throw when
 * the key is missing or not 32 bytes; a token MUST NOT be stored in plaintext.
 */
export function encryptToken(plain: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/**
 * @cc [owner:nareshshah139,label:security] token-unsealed-on-read
 * Every read of a sealed token MUST authenticate it: tampered input or a different key MUST
 * throw, never return garbage. A stored value without the `enc:v1:` prefix is a legacy
 * plaintext token and MUST be returned unchanged, so it stays usable until it is next written.
 */
export function decryptToken(stored: string): string {
  if (!isEncryptedToken(stored)) return stored;
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new TokenCipherError('Stored token is malformed');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, IV_BYTES));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof TokenCipherError) throw error;
    throw new TokenCipherError('Stored token could not be decrypted');
  }
}
