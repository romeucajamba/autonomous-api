import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Implementação nativa RFC-6238 (TOTP) compatível com Google Authenticator / Authy
 * sem dependências externas.
 */
export class TotpUtils {
  static base32Encode(buffer: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = '';

    for (const byte of buffer) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }

    if (bits > 0) {
      output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }

    return output;
  }

  static base32Decode(encoded: string): Buffer {
    const clean = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];

    for (const char of clean) {
      const idx = BASE32_ALPHABET.indexOf(char);
      if (idx === -1) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }

    return Buffer.from(bytes);
  }

  static generateSecret(numBytes = 20): string {
    return this.base32Encode(crypto.randomBytes(numBytes));
  }

  static generateCode(secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
    const counter = Math.floor(timestampMs / 1000 / stepSeconds);
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(BigInt(counter));

    const key = this.base32Decode(secret);
    const hmac = crypto.createHmac('sha1', key).update(counterBuffer).digest();

    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);

    return String(binary % 1_000_000).padStart(6, '0');
  }

  static verifyCode(
    secret: string,
    code: string,
    window = 1,
    timestampMs = Date.now(),
    stepSeconds = 30,
  ): boolean {
    const trimmed = code.trim();
    if (!/^\d{6}$/.test(trimmed)) return false;

    for (let offset = -window; offset <= window; offset++) {
      const expected = this.generateCode(
        secret,
        timestampMs + offset * stepSeconds * 1000,
        stepSeconds,
      );
      if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(trimmed))) {
        return true;
      }
    }

    return false;
  }

  static buildOtpAuthUri(email: string, secret: string, issuer = 'Autonomous'): string {
    const label = encodeURIComponent(`${issuer}:${email}`);
    const encodedIssuer = encodeURIComponent(issuer);
    return `otpauth://totp/${label}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
  }
}
