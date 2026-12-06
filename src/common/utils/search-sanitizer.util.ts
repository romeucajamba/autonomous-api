/**
 * Utilitários de sanitização e escaping para pesquisas de texto livre (Prisma ORM, LIKE/ILIKE e pg_trgm).
 * Previne abuso de wildcards (%%%%), negação de serviço em buscas trigram e caracteres de controlo.
 */

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/g;

/**
 * Sanitiza termo de pesquisa para consultas parametrizadas Prisma (`contains` + `mode: 'insensitive'`).
 * Remove null bytes, caracteres de controlo, sequências abusivas de wildcards e limita o comprimento.
 */
export function sanitizePrismaSearchTerm(
  raw?: string | null,
  maxLength = 100,
): string | undefined {
  if (typeof raw !== 'string') return undefined;

  const cleaned = raw
    .replace(CONTROL_CHARS_REGEX, '')
    .replace(/[%_\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(1, maxLength));

  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Faz escaping explícito de wildcards PostgreSQL (`\`, `%`, `_`) para uso seguro em queries
 * parametrizadas com `LIKE` / `ILIKE` (ex.: `ESCAPE '\'`).
 */
export function escapePostgresLikePattern(
  raw?: string | null,
  maxLength = 100,
): string {
  if (typeof raw !== 'string') return '';

  const cleaned = raw
    .replace(CONTROL_CHARS_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(1, maxLength));

  return cleaned.replace(/([%_\\])/g, '\\$1');
}

/**
 * Sanitiza termo para consultas de similaridade textual PostgreSQL `pg_trgm` (`%`, `similarity()`, `<->`).
 * Remove caracteres de controlo, wildcards e sequências de comentário SQL antes da parametrização.
 */
export function sanitizePgTrgmTerm(
  raw?: string | null,
  maxLength = 80,
): string {
  if (typeof raw !== 'string') return '';

  return raw
    .replace(CONTROL_CHARS_REGEX, '')
    .replace(/--+/g, ' ')
    .replace(/\/\*|\*\//g, ' ')
    .replace(/[%_\\;'"`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(1, maxLength));
}
