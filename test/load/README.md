# Testes de Carga para Picos de Utilização — Autonomous API

Esta pasta contém duas opções complementares para validar a resiliência da API sob picos de tráfego (SLO padrão: **p95 ≤ 500ms**, **p99 ≤ 1000ms**, **taxa de erro < 1%**).

## 1. Runner Nativo Node.js (Zero Dependências)

Funciona imediatamente em qualquer máquina ou pipeline CI/CD sem instalar binários externos:

```bash
# Pico padrão contra servidor local (50 utilizadores virtuais durante 30s)
BASE_URL="http://localhost:3000" \
API_ACCESS_TOKEN="aut_api_..." \
VUS=50 DURATION_SEC=30 RAMP_UP_SEC=5 \
pnpm run test:load

# Com token JWT de utilizador autenticado e exportação de relatório JSON
BASE_URL="https://api.autonomous.ao" \
API_ACCESS_TOKEN="aut_api_..." \
JWT_TOKEN="eyJhbGci..." \
VUS=120 DURATION_SEC=60 \
node test/load/peak-traffic.load.mjs --json-out=load-report.json

# Autoverificação rápida (para CI sem servidor externo)
node test/load/peak-traffic.load.mjs --self-test
```

## 2. Cenário de Pico com Grafana k6 (Até 250 VUs)

Requer [k6](https://k6.io/) instalado:

```bash
BASE_URL="http://localhost:3000" \
API_ACCESS_TOKEN="aut_api_..." \
JWT_TOKEN="eyJhbGci..." \
k6 run test/load/k6-peak-scenario.js
```

### Monitorização durante o Teste de Carga
Enquanto o teste decorre, acompanhe em tempo real:
- `GET /observability/metrics` (latência p50/p95/p99, taxa de erro, event loop lag)
- `GET /observability/queues` (backlog e idade de espera das filas BullMQ)
- `GET /observability/alerts` (disparo automático de alertas se os limiares forem ultrapassados)
