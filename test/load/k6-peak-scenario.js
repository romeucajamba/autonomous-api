import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

const discoveryTrend = new Trend('autonomous_discovery_duration_ms');
const healthTrend = new Trend('autonomous_health_duration_ms');
const errorRate = new Rate('autonomous_http_errors');

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API_ACCESS_TOKEN = __ENV.API_ACCESS_TOKEN || '';
const JWT_TOKEN = __ENV.JWT_TOKEN || '';

export const options = {
  stages: [
    { duration: '30s', target: 50 },  // aquecimento gradual
    { duration: '1m', target: 150 },  // carga sustentada alta
    { duration: '45s', target: 250 }, // pico súbito (spike)
    { duration: '30s', target: 50 },  // recuperação pós-pico
    { duration: '15s', target: 0 },   // arrefecimento
  ],
  thresholds: {
    http_req_duration: ['p(95)<500', 'p(99)<1000'],
    autonomous_discovery_duration_ms: ['p(95)<450'],
    autonomous_health_duration_ms: ['p(95)<200'],
    autonomous_http_errors: ['rate<0.01'],
  },
};

function buildHeaders(useJwt = false) {
  const headers = { Accept: 'application/json' };
  if (API_ACCESS_TOKEN) {
    headers['X-API-Access-Token'] = `Bearer ${API_ACCESS_TOKEN}`;
    if (!useJwt) headers.Authorization = `Bearer ${API_ACCESS_TOKEN}`;
  }
  if (useJwt && JWT_TOKEN) {
    headers.Authorization = `Bearer ${JWT_TOKEN}`;
  }
  return headers;
}

export default function () {
  const r1 = http.get(`${BASE_URL}/service-categories`, { headers: buildHeaders(false) });
  discoveryTrend.add(r1.timings.duration);
  const ok1 = check(r1, { 'categories 200': (r) => r.status === 200 });
  errorRate.add(!ok1);

  const r2 = http.get(`${BASE_URL}/providers?limit=20`, { headers: buildHeaders(false) });
  discoveryTrend.add(r2.timings.duration);
  const ok2 = check(r2, { 'providers 200': (r) => r.status === 200 });
  errorRate.add(!ok2);

  const r3 = http.get(`${BASE_URL}/api/health/ready`);
  healthTrend.add(r3.timings.duration);
  const ok3 = check(r3, { 'health ready 200': (r) => r.status === 200 });
  errorRate.add(!ok3);

  if (JWT_TOKEN) {
    const r4 = http.get(`${BASE_URL}/users/me`, { headers: buildHeaders(true) });
    const ok4 = check(r4, { 'users/me 200': (r) => r.status === 200 });
    errorRate.add(!ok4);
  }

  sleep(0.3);
}
