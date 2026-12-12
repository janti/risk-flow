-- Sprint 13: asynchronous risk exports processed by the worker via the outbox.

CREATE TABLE "export_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "requested_by_membership_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'risks',
    "format" TEXT NOT NULL,
    "query_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "object_key" TEXT,
    "row_count" INTEGER,
    "byte_size" INTEGER,
    "error_code" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "export_jobs_kind_check" CHECK ("kind" IN ('risks')),
    CONSTRAINT "export_jobs_format_check" CHECK ("format" IN ('csv', 'pdf')),
    CONSTRAINT "export_jobs_status_check" CHECK ("status" IN ('queued', 'running', 'ready', 'failed')),
    CONSTRAINT "export_jobs_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "export_jobs_object_key_tenant_check"
        CHECK ("object_key" IS NULL OR "object_key" LIKE 'tenants/' || "tenant_id"::text || '/%')
);

CREATE UNIQUE INDEX "export_jobs_tenant_id_key" ON "export_jobs"("tenant_id", "id");
CREATE INDEX "export_jobs_requester_idx" ON "export_jobs"("tenant_id", "requested_by_membership_id", "created_at");

ALTER TABLE "export_jobs"
    ADD CONSTRAINT "export_jobs_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "export_jobs"
    ADD CONSTRAINT "export_jobs_requester_fk"
    FOREIGN KEY ("tenant_id", "requested_by_membership_id") REFERENCES "memberships"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER export_jobs_set_updated_at
BEFORE UPDATE ON "export_jobs"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE "export_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "export_jobs" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_export_jobs ON "export_jobs"
USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON TABLE "export_jobs" TO riskflow_app, riskflow_worker;
REVOKE DELETE ON TABLE "export_jobs" FROM riskflow_app, riskflow_worker;
