-- CreateTable
CREATE TABLE "financial_idempotency_records" (
    "id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "status_code" INTEGER,
    "response_body" JSONB,
    "resource_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "financial_idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_event_logs" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'gpaygo',
    "event_type" TEXT NOT NULL,
    "transaction_id" TEXT,
    "external_event_id" TEXT,
    "payload" JSONB NOT NULL,
    "signature_valid" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "last_error" TEXT,
    "payment_id" TEXT,
    "ip_address" TEXT,
    "processed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_event_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_runs" (
    "id" TEXT NOT NULL,
    "triggered_by" TEXT NOT NULL DEFAULT 'scheduler',
    "scope" TEXT NOT NULL DEFAULT 'full',
    "lookback_hours" INTEGER NOT NULL DEFAULT 24,
    "status" TEXT NOT NULL DEFAULT 'running',
    "payments_checked" INTEGER NOT NULL DEFAULT 0,
    "gateway_matched" INTEGER NOT NULL DEFAULT 0,
    "wallets_checked" INTEGER NOT NULL DEFAULT 0,
    "webhooks_reprocessed" INTEGER NOT NULL DEFAULT 0,
    "discrepancies_found" INTEGER NOT NULL DEFAULT 0,
    "total_discrepancy_amount" INTEGER NOT NULL DEFAULT 0,
    "summary" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_discrepancies" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "transaction_id" TEXT,
    "expected_amount" INTEGER,
    "actual_amount" INTEGER,
    "delta_amount" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'AOA',
    "status" TEXT NOT NULL DEFAULT 'open',
    "description" TEXT NOT NULL,
    "evidence" JSONB,
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "resolution_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reconciliation_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_adjustments" (
    "id" TEXT NOT NULL,
    "discrepancy_id" TEXT NOT NULL,
    "adjustment_type" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "amount_delta" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'AOA',
    "previous_state" JSONB,
    "new_state" JSONB,
    "reason" TEXT NOT NULL,
    "performed_by_user_id" TEXT NOT NULL,
    "financial_audit_log_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "financial_idempotency_records_expires_at_idx" ON "financial_idempotency_records"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "financial_idempotency_records_scope_user_id_idempotency_key_key" ON "financial_idempotency_records"("scope", "user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "webhook_event_logs_provider_status_created_at_idx" ON "webhook_event_logs"("provider", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "webhook_event_logs_transaction_id_idx" ON "webhook_event_logs"("transaction_id");

-- CreateIndex
CREATE INDEX "reconciliation_runs_status_started_at_idx" ON "reconciliation_runs"("status", "started_at" DESC);

-- CreateIndex
CREATE INDEX "reconciliation_discrepancies_status_severity_created_at_idx" ON "reconciliation_discrepancies"("status", "severity", "created_at" DESC);

-- CreateIndex
CREATE INDEX "reconciliation_discrepancies_category_status_idx" ON "reconciliation_discrepancies"("category", "status");

-- CreateIndex
CREATE INDEX "reconciliation_discrepancies_entity_type_entity_id_idx" ON "reconciliation_discrepancies"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "reconciliation_adjustments_discrepancy_id_created_at_idx" ON "reconciliation_adjustments"("discrepancy_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "reconciliation_adjustments_entity_type_entity_id_idx" ON "reconciliation_adjustments"("entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "reconciliation_discrepancies" ADD CONSTRAINT "reconciliation_discrepancies_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "reconciliation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_adjustments" ADD CONSTRAINT "reconciliation_adjustments_discrepancy_id_fkey" FOREIGN KEY ("discrepancy_id") REFERENCES "reconciliation_discrepancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

