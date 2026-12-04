import { BadRequestException } from '@nestjs/common';
import { encryptToken, isEncryptedToken, isTokenCipherConfigured } from '../../shared/crypto/token-cipher';

/**
 * @cc [owner:nareshshah139,label:security] whatsapp-token-sealed-at-rest
 * A doctor's whatsappAccessToken MUST be stored in user metadata only as a sealed token. Saving a
 * new token MUST answer 400 when TOKEN_ENCRYPTION_KEY is not configured, and MUST NOT write it in
 * plaintext. A legacy plaintext token already stored MUST be sealed on the next metadata save
 * when the key is configured.
 */
export function sealMetadata<T>(metadata: T, tokenWasSubmitted = true): T {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
  const sealed = { ...metadata } as Record<string, unknown>;
  const token = sealed.whatsappAccessToken;
  if (token === undefined || token === null || token === '') return metadata;
  if (typeof token !== 'string') throw new BadRequestException('whatsappAccessToken must be a string');
  if (!tokenWasSubmitted && isEncryptedToken(token)) return metadata;
  if (!isTokenCipherConfigured()) {
    if (tokenWasSubmitted) {
      throw new BadRequestException('WhatsApp access tokens cannot be saved until the server has TOKEN_ENCRYPTION_KEY configured.');
    }
    return metadata;
  }
  sealed.whatsappAccessToken = encryptToken(token);
  return sealed as T;
}
