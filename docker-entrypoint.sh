#!/bin/sh
set -e

echo "==> [autonomous-api] Starting container initialization..."

# Run database migrations automatically on every deploy (zero manual terminal commands)
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  if [ -n "$DATABASE_URL" ]; then
    echo "==> [autonomous-api] DATABASE_URL detected. Running Prisma migrations..."

    # Wait for database availability (up to 30 attempts, 1s interval)
    MAX_RETRIES=30
    RETRY_COUNT=0

    echo "==> [autonomous-api] Verifying database connectivity..."
    until node -e "
      import('pg').then(({ default: pg }) => {
        const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
        client.connect()
          .then(() => { client.end(); process.exit(0); })
          .catch(() => process.exit(1));
      }).catch(() => process.exit(1));
    " 2>/dev/null || [ $RETRY_COUNT -ge $MAX_RETRIES ]; do
      RETRY_COUNT=$((RETRY_COUNT + 1))
      echo "==> [autonomous-api] Waiting for PostgreSQL ($RETRY_COUNT/$MAX_RETRIES)..."
      sleep 1
    done

    if [ $RETRY_COUNT -ge $MAX_RETRIES ]; then
      echo "==> [autonomous-api] Warning: Database connectivity check timed out. Attempting migration anyway..."
    else
      echo "==> [autonomous-api] Database is reachable!"
    fi

    # Resolve pinned Prisma 7 CLI (never unpinned npx)
    if [ -x "./node_modules/.bin/prisma" ]; then
      PRISMA_BIN="./node_modules/.bin/prisma"
    else
      PRISMA_BIN="prisma"
    fi

    # Auto-baseline seguro: se a BD de produção já tiver tabelas antigas (ex.: users)
    # mas ainda não tiver histórico em _prisma_migrations, marca automaticamente o baseline
    # para que o `prisma migrate deploy` aplique as novas migrações sem intervenção manual.
    NEEDS_BASELINE=$(node -e "
      import('pg').then(async ({ default: pg }) => {
        const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await client.connect();
        const res = await client.query(\`
          SELECT
            EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users') AS has_users,
            EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_prisma_migrations') AS has_migrations
        \`);
        await client.end();
        const row = res.rows[0] || {};
        process.stdout.write(row.has_users && !row.has_migrations ? 'yes' : 'no');
      }).catch(() => process.stdout.write('no'));
    " 2>/dev/null || echo "no")

    if [ "$NEEDS_BASELINE" = "yes" ] && [ -d "./prisma/migrations/20261205120000_init_core_schema" ]; then
      echo "==> [autonomous-api] Existing database without _prisma_migrations detected. Applying one-time baseline (20261205120000_init_core_schema)..."
      $PRISMA_BIN migrate resolve --applied 20261205120000_init_core_schema || true
    fi

    if $PRISMA_BIN migrate deploy; then
      echo "==> [autonomous-api] Prisma migrations applied successfully."
    else
      echo "==> [autonomous-api] Warning: Migration deploy failed or no migrations pending. Continuing startup..."
    fi
  else
    echo "==> [autonomous-api] DATABASE_URL is not set. Skipping migrations."
  fi
else
  echo "==> [autonomous-api] RUN_MIGRATIONS is disabled. Skipping migrations."
fi

echo "==> [autonomous-api] Executing application command: $@"
exec "$@"
