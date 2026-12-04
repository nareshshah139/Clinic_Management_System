import { randomBytes } from 'node:crypto';
import { decryptToken, encryptToken, isEncryptedToken, isTokenCipherConfigured, TokenCipherError } from './token-cipher';

const newKey = () => randomBytes(32).toString('base64');

describe('token cipher', () => {
  const original = process.env.TOKEN_ENCRYPTION_KEY;
  beforeEach(() => {
    process.env.TOKEN_ENCRYPTION_KEY = newKey();
  });
  afterAll(() => {
    if (original === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = original;
  });

  it('round-trips a token and never stores it readable', () => {
    const sealed = encryptToken('1//refresh-token-secret');
    expect(sealed.startsWith('enc:v1:')).toBe(true);
    expect(sealed).not.toContain('refresh-token-secret');
    expect(decryptToken(sealed)).toBe('1//refresh-token-secret');
  });

  it('lays the payload out as iv(12) | tag(16) | ciphertext and uses a fresh iv each time', () => {
    const a = encryptToken('same');
    const b = encryptToken('same');
    expect(a).not.toBe(b);
    const raw = Buffer.from(a.slice('enc:v1:'.length), 'base64');
    expect(raw.length).toBe(12 + 16 + Buffer.byteLength('same'));
  });

  it('returns a legacy plaintext value unchanged', () => {
    expect(isEncryptedToken('1//legacy')).toBe(false);
    expect(decryptToken('1//legacy')).toBe('1//legacy');
  });

  it('throws when the stored value was tampered with', () => {
    const raw = Buffer.from(encryptToken('secret').slice('enc:v1:'.length), 'base64');
    for (const index of [0, 12, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[index] ^= 0x01;
      expect(() => decryptToken(`enc:v1:${copy.toString('base64')}`)).toThrow(TokenCipherError);
    }
    expect(() => decryptToken('enc:v1:AAAA')).toThrow(TokenCipherError);
  });

  it('fails to decrypt under a different key', () => {
    const sealed = encryptToken('secret');
    process.env.TOKEN_ENCRYPTION_KEY = newKey();
    expect(() => decryptToken(sealed)).toThrow(TokenCipherError);
  });

  it('refuses to seal without a 32 byte key', () => {
    for (const bad of [undefined, '', randomBytes(16).toString('base64'), randomBytes(33).toString('base64')]) {
      if (bad === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = bad;
      expect(isTokenCipherConfigured()).toBe(false);
      expect(() => encryptToken('secret')).toThrow(TokenCipherError);
    }
  });

  it('still reads legacy plaintext when no key is configured', () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    expect(decryptToken('1//legacy')).toBe('1//legacy');
  });
});
