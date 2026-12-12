import {
  authorize,
  hasEnabledModule,
  loadTenantAccessForMembership,
  type TenantAccess,
} from "@riskflow/auth";
import type { Prisma, TenantDatabase } from "@riskflow/database";
import {
  getObject,
  putObject,
  riskListQuerySchema,
  upsertNotification,
  writeAudit,
  writeOutbox,
  type OutboxHandler,
} from "@riskflow/risk-engine";
import { z } from "zod";
import { generateRiskExport, type RiskExportFormat } from "./export";

export const EXPORT_REQUESTED_EVENT = "export.requested";
export const MAX_ACTIVE_EXPORTS_PER_MEMBER = 3;
export const MAX_EXPORT_ATTEMPTS = 3;
export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
const RECENT_EXPORT_LIMIT = 10;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const riskExportQuerySchema = riskListQuerySchema.omit({ cursor: true, limit: true });

export const exportRequestSchema = z
  .object({
    format: z.enum(["csv", "pdf"]),
    query: riskExportQuerySchema.default({}),
  })
  .strict();

export type ExportRequestInput = z.input<typeof exportRequestSchema>;

export type ExportJobStatus = "queued" | "running" | "ready" | "failed";

export type ExportJobRecord = {
  id: string;
  kind: "risks";
  format: RiskExportFormat;
  status: ExportJobStatus;
  rowCount: number | null;
  byteSize: number | null;
  errorCode: string | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  downloadable: boolean;
};

export type ExportJobError =
  | "forbidden"
  | "module_disabled"
  | "invalid"
  | "not_found"
  | "too_many_exports"
  | "not_ready"
  | "expired";

type ExportJobRow = {
  id: string;
  format: string;
  status: string;
  rowCount: number | null;
  byteSize: number | null;
  errorCode: string | null;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
};

function toRecord(row: ExportJobRow, now: Date): ExportJobRecord {
  return {
    id: row.id,
    kind: "risks",
    format: row.format === "pdf" ? "pdf" : "csv",
    status: row.status as ExportJobStatus,
    rowCount: row.rowCount,
    byteSize: row.byteSize,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    downloadable: row.status === "ready" && Boolean(row.expiresAt && row.expiresAt > now),
  };
}

function canExport(access: TenantAccess): "ok" | "forbidden" | "module_disabled" {
  if (!hasEnabledModule(access, "risk-register")) {
    return "module_disabled";
  }
  if (!authorize(access, "risk:read")) {
    return "forbidden";
  }
  return "ok";
}

/** Object keys are server-generated and tenant-prefixed; the client never supplies one. */
export function exportObjectKey(tenantId: string, jobId: string, format: RiskExportFormat): string {
  return `tenants/${tenantId}/exports/${jobId}/risks.${format}`;
}

export async function requestRiskExport(
  db: TenantDatabase,
  access: TenantAccess,
  input: unknown,
  requestId?: string,
  now = new Date(),
): Promise<ExportJobRecord | ExportJobError> {
  const allowed = canExport(access);
  if (allowed !== "ok") {
    return allowed;
  }
  const parsed = exportRequestSchema.safeParse(input);
  if (!parsed.success) {
    return "invalid";
  }

  return db.withTenant(access.tenant.id, async (tx) => {
    const active = await tx.exportJob.count({
      where: {
        requestedByMembershipId: access.membership.id,
        status: { in: ["queued", "running"] },
      },
    });
    if (active >= MAX_ACTIVE_EXPORTS_PER_MEMBER) {
      return "too_many_exports" as const;
    }

    const job = await tx.exportJob.create({
      data: {
        tenantId: access.tenant.id,
        requestedByMembershipId: access.membership.id,
        kind: "risks",
        format: parsed.data.format,
        queryJson: parsed.data.query as Prisma.InputJsonValue,
        createdAt: now,
      },
    });
    await writeOutbox(tx, {
      tenantId: access.tenant.id,
      type: EXPORT_REQUESTED_EVENT,
      payload: { exportJobId: job.id },
    });
    await writeAudit(tx, {
      tenantId: access.tenant.id,
      actorUserId: access.user.id,
      action: "export.requested",
      entityType: "export_job",
      entityId: job.id,
      after: {
        kind: "risks",
        format: parsed.data.format,
        query: parsed.data.query,
      } as Prisma.InputJsonValue,
      requestId,
    });
    return toRecord(job, now);
  });
}

export async function getExportJob(
  db: TenantDatabase,
  access: TenantAccess,
  jobId: string,
  now = new Date(),
): Promise<ExportJobRecord | ExportJobError> {
  const allowed = canExport(access);
  if (allowed !== "ok") {
    return allowed;
  }
  if (!UUID_PATTERN.test(jobId)) {
    return "not_found";
  }
  const job = await db.withTenant(access.tenant.id, (tx) =>
    tx.exportJob.findFirst({ where: { id: jobId, requestedByMembershipId: access.membership.id } }),
  );
  return job ? toRecord(job, now) : "not_found";
}

export async function listExportJobs(
  db: TenantDatabase,
  access: TenantAccess,
  now = new Date(),
): Promise<ExportJobRecord[] | ExportJobError> {
  const allowed = canExport(access);
  if (allowed !== "ok") {
    return allowed;
  }
  const jobs = await db.withTenant(access.tenant.id, (tx) =>
    tx.exportJob.findMany({
      where: { requestedByMembershipId: access.membership.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: RECENT_EXPORT_LIMIT,
    }),
  );
  return jobs.map((job) => toRecord(job, now));
}

export async function readExportContent(
  db: TenantDatabase,
  access: TenantAccess,
  jobId: string,
  now = new Date(),
): Promise<
  { job: ExportJobRecord; body: Uint8Array; mime: string; filename: string } | ExportJobError
> {
  const allowed = canExport(access);
  if (allowed !== "ok") {
    return allowed;
  }
  if (!UUID_PATTERN.test(jobId)) {
    return "not_found";
  }
  const job = await db.withTenant(access.tenant.id, (tx) =>
    tx.exportJob.findFirst({ where: { id: jobId, requestedByMembershipId: access.membership.id } }),
  );
  if (!job) {
    return "not_found";
  }
  if (job.status !== "ready" || !job.objectKey) {
    return "not_ready";
  }
  if (!job.expiresAt || job.expiresAt <= now) {
    return "expired";
  }
  const format: RiskExportFormat = job.format === "pdf" ? "pdf" : "csv";
  if (job.objectKey !== exportObjectKey(access.tenant.id, job.id, format)) {
    return "not_found";
  }
  const body = await getObject(job.objectKey);
  if (!body) {
    return "not_found";
  }
  return {
    job: toRecord(job, now),
    body,
    mime: format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
    filename: `${access.tenant.slug}-risks.${format}`,
  };
}

async function failJob(
  db: TenantDatabase,
  tenantId: string,
  jobId: string,
  errorCode: string,
  now: Date,
): Promise<"done"> {
  await db.withTenant(tenantId, (tx) =>
    tx.exportJob.update({
      where: { id: jobId },
      data: { status: "failed", errorCode, completedAt: now },
    }),
  );
  return "done";
}

/**
 * Worker side of an export. Tenant context comes from the outbox/job row and the
 * requester's access is re-derived now, so revoked roles or a disabled module
 * stop the export before any file is written. Safe to run more than once:
 * terminal jobs are skipped and the claim is a compare-and-set on status+attempts.
 */
export async function processRiskExportJob(
  db: TenantDatabase,
  tenantId: string,
  jobId: string,
  now = new Date(),
): Promise<"done" | "retry"> {
  if (!UUID_PATTERN.test(jobId)) {
    return "done";
  }
  const claimed = await db.withTenant(tenantId, async (tx) => {
    const job = await tx.exportJob.findFirst({ where: { id: jobId } });
    if (!job || job.status === "ready" || job.status === "failed") {
      return null;
    }
    const updated = await tx.exportJob.updateMany({
      where: { id: job.id, status: job.status, attempts: job.attempts },
      data: { status: "running", attempts: { increment: 1 } },
    });
    return updated.count === 1 ? { ...job, attempts: job.attempts + 1 } : null;
  });
  if (!claimed) {
    return "done";
  }

  try {
    const access = await loadTenantAccessForMembership(db, {
      tenantId,
      membershipId: claimed.requestedByMembershipId,
    });
    if (!access) {
      return failJob(db, tenantId, claimed.id, "requester_inactive", now);
    }
    const query = riskExportQuerySchema.safeParse(claimed.queryJson);
    if (!query.success) {
      return failJob(db, tenantId, claimed.id, "invalid_query", now);
    }
    const format: RiskExportFormat = claimed.format === "pdf" ? "pdf" : "csv";
    const file = await generateRiskExport(db, access, format, query.data);
    if (typeof file === "string") {
      return failJob(db, tenantId, claimed.id, file, now);
    }

    const key = exportObjectKey(tenantId, claimed.id, format);
    await putObject(key, file.body);
    await db.withTenant(tenantId, async (tx) => {
      await tx.exportJob.update({
        where: { id: claimed.id },
        data: {
          status: "ready",
          objectKey: key,
          rowCount: file.rowCount,
          byteSize: file.body.byteLength,
          errorCode: null,
          completedAt: now,
          expiresAt: new Date(now.getTime() + EXPORT_TTL_MS),
        },
      });
      await upsertNotification(tx, {
        tenantId,
        membershipId: claimed.requestedByMembershipId,
        type: "export.ready",
        dedupeKey: `export.ready:${claimed.id}`,
        payload: { exportJobId: claimed.id, format, rowCount: file.rowCount },
      });
    });
    return "done";
  } catch (error) {
    if (claimed.attempts >= MAX_EXPORT_ATTEMPTS) {
      return failJob(db, tenantId, claimed.id, "generation_failed", now);
    }
    await db.withTenant(tenantId, (tx) =>
      tx.exportJob.updateMany({
        where: { id: claimed.id, status: "running" },
        data: { status: "queued" },
      }),
    );
    throw error;
  }
}

export const exportOutboxHandlers: Record<string, OutboxHandler> = {
  [EXPORT_REQUESTED_EVENT]: (db, tenantId, payload, now) => {
    const jobId = typeof payload.exportJobId === "string" ? payload.exportJobId : "";
    return processRiskExportJob(db, tenantId, jobId, now);
  },
};
