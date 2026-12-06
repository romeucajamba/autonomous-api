#!/usr/bin/env node
/**
 * Autonomous API — Static Application Security Testing (SAST) Scanner
 *
 * Audita 100% do código-fonte (src/, excluindo src/generated/ e *.spec.ts) para detetar:
 *  - SQL Injection ($queryRawUnsafe, $executeRawUnsafe, Prisma.raw, concatenação SQL)
 *  - Uso não parametrizado de $queryRaw / $executeRaw
 *  - Code / Command Injection (eval, new Function, child_process exec/execSync)
 *  - Endpoints @Body() sem DTO tipado (class-validator)
 *  - Segredos hardcoded no código-fonte
 */

import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = path.resolve(process.cwd(), 'src');

function collectSourceFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'generated' || entry.name === 'node_modules') continue;
      results.push(...collectSourceFiles(full));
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

const RULES = [
  {
    id: 'SQLI-001',
    severity: 'CRITICAL',
    description: 'Uso proibido de $queryRawUnsafe ou $executeRawUnsafe (risco de SQL Injection).',
    pattern: /\$(?:query|execute)RawUnsafe\b/g,
  },
  {
    id: 'SQLI-002',
    severity: 'CRITICAL',
    description: 'Uso proibido de Prisma.raw() (interpolação SQL não parametrizada).',
    pattern: /\bPrisma\.raw\s*\(/g,
  },
  {
    id: 'SQLI-003',
    severity: 'HIGH',
    description:
      '$queryRaw/$executeRaw chamado como função sem Prisma.sql (use sempre template literal parametrizado $queryRaw`...`).',
    pattern: /\$(?:query|execute)Raw\s*\(\s*(?!Prisma\.sql\b)/g,
  },
  {
    id: 'SQLI-004',
    severity: 'CRITICAL',
    description: 'Concatenação ou interpolação direta de SQL em .query(...).',
    pattern: /\.query\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*(?:SELECT|INSERT|UPDATE|DELETE)\b[^'"]*['"]\s*\+)/gi,
  },
  {
    id: 'CODE-001',
    severity: 'CRITICAL',
    description: 'Uso proibido de eval() ou new Function() (Code Injection).',
    pattern: /\b(?:eval\s*\(|new\s+Function\s*\()/g,
  },
  {
    id: 'CMD-001',
    severity: 'HIGH',
    description: 'Uso de child_process exec/execSync no código da API (Command Injection).',
    pattern: /\b(?:execSync|child_process)\b/g,
  },
  {
    id: 'SECRET-001',
    severity: 'CRITICAL',
    description: 'Possível segredo real hardcoded no código-fonte.',
    pattern: /(?:xkeysib-[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|sk_live_[a-zA-Z0-9]{16,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/g,
  },
];

function findLineNumber(content, index) {
  return content.slice(0, index).split('\n').length;
}

function scanAll() {
  const files = collectSourceFiles(SRC_ROOT);
  const findings = [];
  const rawQueryAudit = [];

  for (const file of files) {
    const rel = path.relative(process.cwd(), file);
    const content = fs.readFileSync(file, 'utf8');

    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(content)) !== null) {
        const line = findLineNumber(content, match.index);
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: rel,
          line,
          description: rule.description,
          snippet: match[0].slice(0, 80),
        });
      }
    }

    // Regista todas as ocorrências legítimas de $queryRaw / $executeRaw para auditoria explícita
    const rawTagRegex = /\$(?:query|execute)Raw`([^`]+)`/g;
    let rawMatch;
    while ((rawMatch = rawTagRegex.exec(content)) !== null) {
      rawQueryAudit.push({
        file: rel,
        line: findLineNumber(content, rawMatch.index),
        sql: rawMatch[1].trim().slice(0, 100),
      });
    }

    // Garante que 100% dos @Body(...) em controllers utilizam DTO class-validator
    if (file.endsWith('.controller.ts')) {
      const bodyRegex = /@Body\([^)]*\)\s+[a-zA-Z0-9_]+\s*:\s*([a-zA-Z0-9_]+)/g;
      let bodyMatch;
      while ((bodyMatch = bodyRegex.exec(content)) !== null) {
        const typeName = bodyMatch[1];
        if (!typeName.endsWith('Dto')) {
          findings.push({
            ruleId: 'DTO-001',
            severity: 'HIGH',
            file: rel,
            line: findLineNumber(content, bodyMatch.index),
            description: `Parâmetro @Body() tipado como "${typeName}" em vez de DTO validado com class-validator.`,
            snippet: bodyMatch[0],
          });
        }
      }
    }
  }

  console.log(`[SAST] Ficheiros auditados: ${files.length}`);
  console.log(`[SAST] Ocorrências parametrizadas de $queryRaw/$executeRaw auditadas: ${rawQueryAudit.length}`);
  for (const r of rawQueryAudit) {
    console.log(`  ✓ ${r.file}:${r.line} -> ${r.sql}`);
  }

  if (findings.length > 0) {
    console.error(`\n[SAST][FAIL] ${findings.length} problema(s) de segurança detetado(s):`);
    for (const f of findings) {
      console.error(`  ❌ [${f.severity}][${f.ruleId}] ${f.file}:${f.line} — ${f.description}`);
    }
    process.exit(1);
  }

  console.log('[SAST][PASS] 0 padrões inseguros detetados (SQLi, Code/Command Injection, DTOs e Segredos).');
}

scanAll();
