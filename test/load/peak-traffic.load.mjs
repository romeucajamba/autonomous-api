#!/usr/bin/env node
/**
 * Autonomous API — Teste de Carga Nativo para Picos de Utilização (Zero Dependências)
 *
 * Exemplo de execução:
 *   BASE_URL="http://localhost:3000" API_ACCESS_TOKEN="..." VUS=50 DURATION_SEC=30 pnpm run test:load
 *
 * Modo de autoverificação (CI):
 *   node test/load/peak-traffic.load.mjs --self-test
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const args = new Set(process.argv.slice(2));
const SELF_TEST = args.has('--self-test');
const JSON_OUT_ARG = process.argv.find((a) => a.startsWith('--json-out='));
const JSON_OUT = JSON_OUT_ARG ? JSON_OUT_ARG.split('=')[1] : process.env.LOAD_REPORT_JSON || '';

const VUS = Math.max(1, Number(process.env.VUS || (SELF_TEST ? 10 : 50)));
const DURATION_SEC = Math.max(1, Number(process.env.DURATION_SEC || (SELF_TEST ? 3 : 30)));
const RAMP_UP_SEC = Math.max(0, Number(process.env.RAMP_UP_SEC || (SELF_TEST ? 0 : 5)));
const REQUEST_TIMEOUT_MS = Math.max(500, Number(process.env.REQUEST_TIMEOUT_MS || 5000));

const MAX_P95_MS = Number(process.env.MAX_P95_MS || 500);
const MAX_P99_MS = Number(process.env.MAX_P99_MS || 1000);
const MAX_ERROR_RATE_PCT = Number(process.env.MAX_ERROR_RATE_PCT || 1);

const API_ACCESS_TOKEN = (process.env.API_ACCESS_TOKEN || '').trim();
const JWT_TOKEN = (process.env.JWT_TOKEN || '').trim();

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return Number(sortedValues[idx].toFixed(2));
}

function buildScenarioMix() {
  const scenarios = [
    { name: 'GET /service-categories', path: '/service-categories', weight: 35, auth: 'api' },
    { name: 'GET /providers', path: '/providers?limit=20', weight: 35, auth: 'api' },
    { name: 'GET /api/health/live', path: '/api/health/live', weight: 15, auth: 'none' },
    { name: 'GET /api/health/ready', path: '/api/health/ready', weight: 15, auth: 'none' },
  ];

  if (JWT_TOKEN) {
    scenarios.push({ name: 'GET /users/me', path: '/users/me', weight: 20, auth: 'jwt' });
    scenarios.push({
      name: 'GET /observability/business-metrics',
      path: '/observability/business-metrics',
      weight: 10,
      auth: 'jwt',
    });
  }

  const totalWeight = scenarios.reduce((sum, s) => sum + s.weight, 0);
  return { scenarios, totalWeight };
}

function pickScenario(mix) {
  let cursor = Math.random() * mix.totalWeight;
  for (const s of mix.scenarios) {
    cursor -= s.weight;
    if (cursor <= 0) return s;
  }
  return mix.scenarios[0];
}

function buildHeaders(authMode) {
  const headers = {
    Accept: 'application/json',
  };
  if (API_ACCESS_TOKEN) {
    headers['X-API-Access-Token'] = `Bearer ${API_ACCESS_TOKEN}`;
  }
  if (authMode === 'jwt' && JWT_TOKEN) {
    headers.Authorization = `Bearer ${JWT_TOKEN}`;
  } else if (authMode === 'api' && API_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${API_ACCESS_TOKEN}`;
  }
  return headers;
}

async function startSelfTestServer() {
  const server = http.createServer((req, res) => {
    const delay = Math.floor(Math.random() * 12);
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    }, delay);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

async function main() {
  let selfServer = null;
  let baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');

  if (SELF_TEST) {
    const started = await startSelfTestServer();
    selfServer = started.server;
    baseUrl = started.baseUrl;
  }

  const mix = buildScenarioMix();
  const latencies = [];
  const statusCounts = {};
  const perEndpoint = {};
  let totalRequests = 0;
  let errorRequests = 0;
  let timeoutErrors = 0;

  const endAt = performance.now() + DURATION_SEC * 1000;
  const startedAt = performance.now();

  console.log(
    `[LOAD_TEST] Iniciando pico de carga contra ${baseUrl} | VUs=${VUS} | Duração=${DURATION_SEC}s | RampUp=${RAMP_UP_SEC}s`,
  );

  async function runVirtualUser(vuIndex) {
    if (RAMP_UP_SEC > 0) {
      const startDelayMs = Math.floor((vuIndex / VUS) * RAMP_UP_SEC * 1000);
      await new Promise((r) => setTimeout(r, startDelayMs));
    }

    while (performance.now() < endAt) {
      const scenario = pickScenario(mix);
      const url = `${baseUrl}${scenario.path}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      const reqStart = performance.now();

      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: buildHeaders(scenario.auth),
          signal: controller.signal,
        });
        await response.arrayBuffer();
        const elapsedMs = performance.now() - reqStart;

        totalRequests++;
        latencies.push(elapsedMs);
        statusCounts[response.status] = (statusCounts[response.status] || 0) + 1;

        if (!perEndpoint[scenario.name]) {
          perEndpoint[scenario.name] = { count: 0, errors: 0, latencies: [] };
        }
        perEndpoint[scenario.name].count++;
        perEndpoint[scenario.name].latencies.push(elapsedMs);

        if (response.status >= 500 || response.status === 0) {
          errorRequests++;
          perEndpoint[scenario.name].errors++;
        }
      } catch {
        const elapsedMs = performance.now() - reqStart;
        totalRequests++;
        errorRequests++;
        timeoutErrors++;
        latencies.push(elapsedMs);
        statusCounts.ERR = (statusCounts.ERR || 0) + 1;

        if (!perEndpoint[scenario.name]) {
          perEndpoint[scenario.name] = { count: 0, errors: 0, latencies: [] };
        }
        perEndpoint[scenario.name].count++;
        perEndpoint[scenario.name].errors++;
        perEndpoint[scenario.name].latencies.push(elapsedMs);
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }

  await Promise.all(Array.from({ length: VUS }, (_, i) => runVirtualUser(i)));

  const totalElapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
  const sorted = [...latencies].sort((a, b) => a - b);
  const avgMs =
    sorted.length > 0
      ? Number((sorted.reduce((sum, v) => sum + v, 0) / sorted.length).toFixed(2))
      : 0;
  const p50Ms = percentile(sorted, 50);
  const p95Ms = percentile(sorted, 95);
  const p99Ms = percentile(sorted, 99);
  const maxMs = sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0;
  const rps = Number((totalRequests / totalElapsedSec).toFixed(2));
  const errorRatePct =
    totalRequests > 0 ? Number(((errorRequests / totalRequests) * 100).toFixed(2)) : 0;

  const endpointBreakdown = Object.entries(perEndpoint).map(([name, stats]) => {
    const s = [...stats.latencies].sort((a, b) => a - b);
    return {
      endpoint: name,
      requests: stats.count,
      errors: stats.errors,
      p50Ms: percentile(s, 50),
      p95Ms: percentile(s, 95),
      p99Ms: percentile(s, 99),
    };
  });

  const sloPassed =
    p95Ms <= MAX_P95_MS && p99Ms <= MAX_P99_MS && errorRatePct <= MAX_ERROR_RATE_PCT;

  const report = {
    timestamp: new Date().toISOString(),
    target: baseUrl,
    config: { vus: VUS, durationSec: DURATION_SEC, rampUpSec: RAMP_UP_SEC },
    summary: {
      totalRequests,
      rps,
      errorRequests,
      timeoutErrors,
      errorRatePct,
      latencyMs: { avg: avgMs, p50: p50Ms, p95: p95Ms, p99: p99Ms, max: maxMs },
      statusCounts,
    },
    endpoints: endpointBreakdown,
    slo: {
      maxP95Ms: MAX_P95_MS,
      maxP99Ms: MAX_P99_MS,
      maxErrorRatePct: MAX_ERROR_RATE_PCT,
      passed: sloPassed,
    },
  };

  console.log('\n================ RELATÓRIO DE CARGA (AUTONOMOUS API) ================');
  console.log(`Total Requests : ${totalRequests} (${rps} req/s)`);
  console.log(`Erros 5xx/Net  : ${errorRequests} (${errorRatePct}%)`);
  console.log(`Latência (ms)  : avg=${avgMs} | p50=${p50Ms} | p95=${p95Ms} | p99=${p99Ms} | max=${maxMs}`);
  console.log(`Status HTTP    : ${JSON.stringify(statusCounts)}`);
  console.log(`SLO Resultado  : ${sloPassed ? 'PASSOU ✅' : 'FALHOU ❌'}`);
  console.log('=====================================================================\n');

  if (JSON_OUT) {
    await fs.writeFile(JSON_OUT, JSON.stringify(report, null, 2), 'utf8');
    console.log(`[LOAD_TEST] Relatório JSON guardado em: ${JSON_OUT}`);
  }

  if (selfServer) {
    await new Promise((resolve) => selfServer.close(resolve));
  }

  if (!sloPassed) {
    process.exit(1);
  }
}

await main();
