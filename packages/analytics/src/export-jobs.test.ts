import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTenantAccess } from "@riskflow/auth";
import { oidcAuthSubject } from "@riskflow/database";
import { startTestDatabase, type TestDatabase } from "@riskflow/database/testing";
import { drainOutbox, listNotifications, listRisks } from "@riskflow/risk-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EXPORT_TTL_MS,
  MAX_ACTIVE_EXPORTS_PER_MEMBER,
  MAX_EXPORT_ATTEMPTS,
  exportOutboxHandlers,
  getExportJob,
  listExportJobs,
  readExportContent,
  requestRiskExport,
  type ExportJobRecord,
} from "./export-jobs";

describe("asynchronous risk exports", () => {
  let db: TestDatabase;
  let storageDir: string;
  const previousStorage = process.env.OBJECT_STORAGE_DIR;

  beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), "riskflow-exports-"));
    process.env.OBJECT_STORAGE_DIR = storageDir;
    db = await startTestDatabase();
  }, 300_000);

  afterAll(async () => {
    if (previousStorage === undefined) {
      delete process.env.OBJECT_STORAGE_DIR;
    } else {
      process.env.OBJECT_STORAGE_DIR = previousStorage;
    }
    await db?.stop();
    await rm(storageDir, { recursive: true, force: true });
  });

  async function access(accountId: string, tenantSlug: string) {
    const loaded = await loadTenantAccess(db.app, {
      authSubject: oidcAuthSubject(accountId),
      tenantSlug,
    });
    if (!loaded) {
      throw new Error(`missing access ${accountId}/${tenantSlug}`);
    }
    return loaded;
  }

  function job(value: ExportJobRecord | string): ExportJobRecord {
    if (typeof value === "string") {
      throw new Error(`export request failed: ${value}`);
    }
    return value;
  }

  const drain = () => drainOutbox(db.worker, 25, new Date(), exportOutboxHandlers);

  it("builds the file in the worker, scoped to the tenant, exactly once", async () => {
    const acme = await access("acme-admin", "acme");
    const globex = await access("globex-admin", "globex");
    const otherAcme = await access("acme-risk-manager", "acme");

    const queued = job(
      await requestRiskExport(db.app, acme, { format: "csv", query: { sort: "code" } }, "req-1"),
    );
    expect(queued.status).toBe("queued");
    expect(queued.downloadable).toBe(false);
    expect(await readExportContent(db.app, acme, queued.id)).toBe("not_ready");

    const first = await drain();
    expect(first.processed).toBeGreaterThan(0);
    const second = await drain();
    expect(second.processed).toBe(0);

    const ready = job(await getExportJob(db.app, acme, queued.id));
    expect(ready.status).toBe("ready");
    expect(ready.downloadable).toBe(true);

    const content = await readExportContent(db.app, acme, queued.id);
    if (typeof content === "string") {
      throw new Error(`content failed: ${content}`);
    }
    const csv = Buffer.from(content.body).toString("utf8");
    expect(csv).toContain("Single-source supplier outage");
    expect(csv).not.toContain("Unencrypted backup media");
    expect(content.filename).toBe("acme-risks.csv");

    const permitted = await listRisks(db.app, acme, { limit: 100, sort: "code" });
    if (typeof permitted === "string") {
      throw new Error("list failed");
    }
    expect(ready.rowCount).toBe(csv.trim().split("\n").length - 1);
    expect(ready.rowCount).toBeGreaterThanOrEqual(permitted.items.length);

    // Other tenant: RLS hides the row; same tenant, other member: owner check hides it.
    expect(await getExportJob(db.app, globex, queued.id)).toBe("not_found");
    expect(await readExportContent(db.app, globex, queued.id)).toBe("not_found");
    expect(await readExportContent(db.app, otherAcme, queued.id)).toBe("not_found");
    expect(await getExportJob(db.app, acme, "not-a-uuid")).toBe("not_found");

    const inbox = await listNotifications(db.app, acme, { limit: 25, unread: false });
    if (typeof inbox === "string") {
      throw new Error("inbox failed");
    }
    expect(
      inbox.items.filter(
        (item) => item.type === "export.ready" && item.payload.exportJobId === queued.id,
      ),
    ).toHaveLength(1);

    const later = new Date(Date.now() + EXPORT_TTL_MS + 60_000);
    expect(await readExportContent(db.app, acme, queued.id, later)).toBe("expired");

    const listed = await listExportJobs(db.app, acme);
    expect(Array.isArray(listed) && listed.some((item) => item.id === queued.id)).toBe(true);
  });

  it("exports only the rows inside a scoped manager's org units", async () => {
    const manager = await access("acme-manager", "acme");
    const queued = job(await requestRiskExport(db.app, manager, { format: "csv", query: {} }));
    await drain();
    const ready = job(await getExportJob(db.app, manager, queued.id));
    expect(ready.status).toBe("ready");

    let total = 0;
    let cursor: string | undefined;
    do {
      const page = await listRisks(db.app, manager, { limit: 100, sort: "createdAt", cursor });
      if (typeof page === "string") {
        throw new Error("list failed");
      }
      total += page.items.length;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ready.rowCount).toBe(total);
  });

  it("produces a PDF for the pdf format", async () => {
    const acme = await access("acme-admin", "acme");
    const queued = job(await requestRiskExport(db.app, acme, { format: "pdf" }));
    await drain();
    const content = await readExportContent(db.app, acme, queued.id);
    if (typeof content === "string") {
      throw new Error(`content failed: ${content}`);
    }
    expect(content.mime).toBe("application/pdf");
    expect(Buffer.from(content.body).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("validates requests and limits queued exports per member", async () => {
    const employee = await access("acme-employee", "acme");
    expect(await requestRiskExport(db.app, employee, { format: "xlsx" })).toBe("invalid");
    expect(
      await requestRiskExport(db.app, employee, { format: "csv", objectKey: "tenants/x" }),
    ).toBe("invalid");

    for (let index = 0; index < MAX_ACTIVE_EXPORTS_PER_MEMBER; index += 1) {
      job(await requestRiskExport(db.app, employee, { format: "csv" }));
    }
    expect(await requestRiskExport(db.app, employee, { format: "csv" })).toBe("too_many_exports");
    await drain();
    job(await requestRiskExport(db.app, employee, { format: "csv" }));
    await drain();
  });

  it("checks the module again in the worker and writes no file when it is disabled", async () => {
    const acme = await access("acme-admin", "acme");
    const queued = job(await requestRiskExport(db.app, acme, { format: "csv" }));
    await db.app.withTenant(acme.tenant.id, (tx) =>
      tx.tenantModule.updateMany({
        where: { moduleKey: "risk-register" },
        data: { enabled: false },
      }),
    );
    try {
      await drain();
    } finally {
      await db.app.withTenant(acme.tenant.id, (tx) =>
        tx.tenantModule.updateMany({
          where: { moduleKey: "risk-register" },
          data: { enabled: true },
        }),
      );
    }
    const failed = job(await getExportJob(db.app, acme, queued.id));
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("module_disabled");
    expect(await readExportContent(db.app, acme, queued.id)).toBe("not_ready");
  });

  it("retries storage failures and fails the job after the attempt limit", async () => {
    const acme = await access("acme-admin", "acme");
    const queued = job(await requestRiskExport(db.app, acme, { format: "csv" }));
    const blocker = join(storageDir, "not-a-directory");
    await writeFile(blocker, "x");
    process.env.OBJECT_STORAGE_DIR = blocker;
    try {
      for (let attempt = 1; attempt < MAX_EXPORT_ATTEMPTS; attempt += 1) {
        const summary = await drain();
        expect(summary.retried).toBe(1);
        expect(job(await getExportJob(db.app, acme, queued.id)).status).toBe("queued");
      }
      const last = await drain();
      expect(last.processed).toBe(1);
    } finally {
      process.env.OBJECT_STORAGE_DIR = storageDir;
    }
    const failed = job(await getExportJob(db.app, acme, queued.id));
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("generation_failed");
    expect((await drain()).processed).toBe(0);
  });
});
