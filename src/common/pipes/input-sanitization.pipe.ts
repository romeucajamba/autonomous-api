import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PRESERVE_EXACT_KEYS = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'passwordHash',
  'secret',
  'token',
  'refreshToken',
  'accessToken',
  'code',
]);

/**
 * Sanitiza recursivamente strings contra null bytes, scripts XSS (<script>, javascript:, handlers inline)
 * e bloqueia chaves de prototype pollution (__proto__, constructor, prototype).
 */
export function sanitizeInputValue(value: unknown, key?: string, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return value;

  if (Buffer.isBuffer(value)) return value;

  if (typeof value === 'string') {
    if (key && PRESERVE_EXACT_KEYS.has(key)) {
      return value.replace(/\0/g, '');
    }

    return value
      .replace(/\0/g, '')
      .replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, '')
      .replace(/<\s*\/?\s*(script|iframe|object|embed)\b[^>]*>/gi, '')
      .replace(/\bjavascript\s*:/gi, '')
      .replace(/\bon(error|load|click|mouseover|focus|blur)\s*=/gi, '')
      .trim();
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeInputValue(item, undefined, depth + 1));
  }

  if (typeof value === 'object') {
    // Não altera objetos de upload Multer (buffer/stream/mimetype)
    const record = value as Record<string, unknown>;
    if ('fieldname' in record && 'originalname' in record && 'mimetype' in record) {
      return value;
    }

    const sanitized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (FORBIDDEN_PROTO_KEYS.has(k)) {
        continue;
      }
      sanitized[k] = sanitizeInputValue(v, k, depth + 1);
    }
    return sanitized;
  }

  return value;
}

/**
 * Pipe global de sanitização de inputs (body, query e params) executado antes do ValidationPipe.
 */
@Injectable()
export class InputSanitizationPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (
      metadata.type !== 'body' &&
      metadata.type !== 'query' &&
      metadata.type !== 'param'
    ) {
      return value;
    }
    return sanitizeInputValue(value, metadata.data);
  }
}
