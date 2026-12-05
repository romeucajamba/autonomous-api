import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../../config/env.config.js';

const ENC_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

export class CryptoUtils {
  private static readonly SALT_ROUNDS = 12;

  /**
   * Hashes a plain text password with a secure salt.
   */
  static async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, this.SALT_ROUNDS);
  }

  /**
   * Compares a plain text password with an existing hash.
   */
  static async comparePassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  /**
   * Deriva chave simétrica de 32 bytes (256 bits) para AES-256-GCM e HMAC
   */
  private static getKeyMaterial(): Buffer {
    const rawSecret =
      env.DATA_ENCRYPTION_KEY && env.DATA_ENCRYPTION_KEY.length >= 16
        ? env.DATA_ENCRYPTION_KEY
        : env.JWT_SECRET;
    return crypto.createHash('sha256').update(rawSecret).digest();
  }

  /**
   * Criptografa dados sensíveis (NIF, BI, IBAN, números de documento) usando AES-256-GCM
   */
  static encryptSensitive(plaintext: string): string {
    const clean = plaintext.trim();
    if (!clean) return clean;
    if (clean.startsWith(ENC_PREFIX)) return clean;

    const key = this.getKeyMaterial();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([
      cipher.update(clean, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  /**
   * Descriptografa dados sensíveis AES-256-GCM (retorna o valor original caso seja texto legado não cifrado)
   */
  static decryptSensitive(payload: string): string {
    if (!payload || !payload.startsWith(ENC_PREFIX)) {
      return payload;
    }

    const body = payload.slice(ENC_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) {
      throw new Error('Formato de dado criptografado inválido.');
    }

    const [ivB64, tagB64, cipherB64] = parts;
    const key = this.getKeyMaterial();
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      key,
      Buffer.from(ivB64, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  /**
   * Verifica se uma string já está cifrada no formato enc:v1:
   */
  static isEncrypted(value?: string | null): boolean {
    return Boolean(value && value.startsWith(ENC_PREFIX));
  }

  /**
   * Gera índice cego determinístico (HMAC-SHA256) para deteção de duplicados sem expor texto claro
   */
  static hashForLookup(value: string): string {
    const normalized = value.trim().toUpperCase().replace(/[\s-]+/g, '');
    return crypto
      .createHmac('sha256', this.getKeyMaterial())
      .update(normalized)
      .digest('hex');
  }

  /**
   * Mascara dados sensíveis para exibição segura em respostas HTTP e logs (ex.: AO06*****************0123)
   */
  static maskSensitive(
    value?: string | null,
    visibleStart = 4,
    visibleEnd = 4,
  ): string | null {
    if (!value) return null;
    const plain = this.isEncrypted(value) ? this.decryptSensitive(value) : value;
    const clean = plain.trim();
    if (clean.length <= visibleStart + visibleEnd) {
      return '*'.repeat(Math.max(4, clean.length));
    }
    const middleLen = Math.max(4, clean.length - visibleStart - visibleEnd);
    return `${clean.slice(0, visibleStart)}${'*'.repeat(middleLen)}${clean.slice(-visibleEnd)}`;
  }
}
