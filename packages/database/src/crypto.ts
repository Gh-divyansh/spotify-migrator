import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;

function parseMasterKey(hexKey: string): Buffer {
  if (!HEX_64_REGEX.test(hexKey)) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal string (32 bytes).',
    );
  }
  return Buffer.from(hexKey, 'hex');
}

export function encryptSecret(plaintext: string, hexKey: string): string {
  const key = parseMasterKey(hexKey);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    ENVELOPE_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export function decryptSecret(envelope: string, hexKey: string): string {
  const key = parseMasterKey(hexKey);
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error('Unsupported or malformed encrypted credential envelope.');
  }

  const [, ivB64, tagB64, ciphertextB64] = parts;
  if (!ivB64 || !tagB64 || ciphertextB64 === undefined) {
    throw new Error('Malformed encrypted credential envelope.');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (
    iv.length !== IV_LENGTH_BYTES ||
    authTag.length !== AUTH_TAG_LENGTH_BYTES
  ) {
    throw new Error('Invalid encrypted credential parameters.');
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } catch {
    throw new Error('Failed to decrypt stored credential.');
  }
}
