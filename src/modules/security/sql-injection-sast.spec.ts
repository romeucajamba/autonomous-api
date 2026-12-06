import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Body, Controller, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  escapePostgresLikePattern,
  sanitizePgTrgmTerm,
  sanitizePrismaSearchTerm,
} from '../../common/utils/search-sanitizer.util.js';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.js';

function collectSrcFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'generated' || entry.name === 'node_modules') continue;
      results.push(...collectSrcFiles(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      results.push(full);
    }
  }
  return results;
}

@Controller('sast-test-payload')
class PayloadSizeTestController {
  @Post()
  echo(@Body() body: Record<string, unknown>) {
    return { received: Object.keys(body).length };
  }
}

describe('Secção 27 — Prevenção de SQL Injection, Validação & SAST', () => {
  it('SAST: garante 0 usos de $queryRawUnsafe, $executeRawUnsafe, Prisma.raw, SQL concatenado ou @Body() sem DTO em src/', () => {
    const srcFiles = collectSrcFiles(path.resolve(process.cwd(), 'src'));
    expect(srcFiles.length).toBeGreaterThan(100);

    const violations: string[] = [];
    const rawQueryUsages: string[] = [];

    for (const file of srcFiles) {
      const rel = path.relative(process.cwd(), file);
      const content = fs.readFileSync(file, 'utf8');

      if (/\$(?:query|execute)RawUnsafe\b/.test(content)) {
        violations.push(`SQLI-Unsafe: ${rel}`);
      }
      if (/\bPrisma\.raw\s*\(/.test(content)) {
        violations.push(`Prisma.raw: ${rel}`);
      }
      if (/\$(?:query|execute)Raw\s*\(\s*(?!Prisma\.sql\b)/.test(content)) {
        violations.push(`Unparameterized $queryRaw/$executeRaw: ${rel}`);
      }
      if (/\b(?:eval\s*\(|new\s+Function\s*\()/.test(content)) {
        violations.push(`CodeInjection: ${rel}`);
      }

      const rawTagMatches = content.match(/\$(?:query|execute)Raw`[^`]+`/g) || [];
      for (const m of rawTagMatches) {
        rawQueryUsages.push(`${rel}: ${m}`);
      }

      if (file.endsWith('.controller.ts')) {
        const bodyMatches = [
          ...content.matchAll(/@Body\([^)]*\)\s+[a-zA-Z0-9_]+\s*:\s*([a-zA-Z0-9_]+)/g),
        ];
        for (const match of bodyMatches) {
          if (!match[1].endsWith('Dto')) {
            violations.push(`Non-DTO @Body(${match[1]}): ${rel}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
    // Confirma que a única query raw auditada é o health check seguro `SELECT 1`
    expect(rawQueryUsages.every((u) => u.includes('SELECT 1'))).toBe(true);
  });

  it('deve sanitizar e fazer escaping seguro em termos de pesquisa livre (Prisma, LIKE/ILIKE e pg_trgm)', () => {
    // Wildcard flood & null bytes
    expect(sanitizePrismaSearchTerm('  %%%%___canalizador\u0000  ')).toBe('canalizador');
    expect(sanitizePrismaSearchTerm('%%%%%___\\\\')).toBeUndefined();
    expect(sanitizePrismaSearchTerm('a'.repeat(300), 50)?.length).toBe(50);

    // Escaping explícito para LIKE/ILIKE PostgreSQL
    expect(escapePostgresLikePattern('50%_desconto\\ao')).toBe('50\\%\\_desconto\\\\ao');

    // Sanitização pg_trgm contra comentários SQL e metacaracteres
    expect(sanitizePgTrgmTerm("eletricista' OR 1=1 -- /*drop*/")).toBe('eletricista OR 1=1 drop');
    expect(sanitizePgTrgmTerm('  canalização   luanda  ')).toBe('canalização luanda');
  });

  it('deve rejeitar payloads JSON excessivos com HTTP 413 Payload Too Large padronizado', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PayloadSizeTestController],
    }).compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json', { limit: '1kb' });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    const oversizedPayload = { data: 'X'.repeat(4096) };
    const res = await request(app.getHttpServer())
      .post('/sast-test-payload')
      .send(oversizedPayload)
      .expect(413);

    expect(res.body.success).toBe(false);
    expect(res.body.statusCode).toBe(413);
    expect(res.body.error).toBe('PayloadTooLargeException');

    await app.close();
  });
});
