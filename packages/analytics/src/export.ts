import { authorize, hasEnabledModule, type TenantAccess } from "@riskflow/auth";
import type { TenantDatabase } from "@riskflow/database";
import { listRisks, type RiskListQuery } from "@riskflow/risk-engine";
import { toCsv } from "./csv";
import { buildSimplePdf } from "./pdf";

export type RiskExportQuery = Omit<RiskListQuery, "cursor" | "limit"> & { limit?: number };

export type RiskExportFormat = "csv" | "pdf";

export type RiskExportFile = {
  body: Uint8Array;
  rowCount: number;
  mime: string;
  extension: RiskExportFormat;
};

const CSV_HEADER = ["code", "title", "status", "category", "orgUnit", "owner", "inherentScore", "residualScore", "createdAt"];
const PDF_MAX_LINES = 50;
const EXPORT_PAGE_SIZE = 100;

type ExportRisk = Awaited<ReturnType<typeof listRisks>> extends infer R
  ? R extends { items: (infer Item)[] }
    ? Item
    : never
  : never;

/** Pages through every risk the caller may read, using the same authorization-aware list query as the register. */
async function collectRisks(
  db: TenantDatabase,
  access: TenantAccess,
  query: RiskExportQuery,
): Promise<ExportRisk[] | "forbidden" | "module_disabled"> {
  if (!hasEnabledModule(access, "risk-register")) {
    return "module_disabled";
  }
  if (!authorize(access, "risk:read")) {
    return "forbidden";
  }

  const risks: ExportRisk[] = [];
  let cursor: string | undefined;
  do {
    const page = await listRisks(db, access, {
      ...query,
      cursor,
      limit: EXPORT_PAGE_SIZE,
      sort: query.sort ?? "createdAt",
    });
    if (page === "forbidden" || page === "module_disabled") {
      return page;
    }
    risks.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return risks;
}

function risksToCsv(risks: ExportRisk[]): string {
  return toCsv(
    CSV_HEADER,
    risks.map((risk) => [
      risk.code,
      risk.title,
      risk.status,
      risk.category.code,
      risk.orgUnit.name,
      risk.owner.displayName,
      risk.latestInherent ? String(risk.latestInherent.score) : "",
      risk.latestResidual ? String(risk.latestResidual.score) : "",
      risk.createdAt,
    ]),
  );
}

function risksToPdf(access: TenantAccess, risks: ExportRisk[]): Uint8Array {
  const lines = risks.map(
    (risk) =>
      `${risk.code}  ${risk.title}  ${risk.status}  ${risk.category.code}  inh:${risk.latestInherent?.score ?? "-"}  res:${risk.latestResidual?.score ?? "-"}`,
  );
  return buildSimplePdf(`RiskFlow ${access.tenant.slug} risk summary`, lines.slice(0, PDF_MAX_LINES));
}

export async function generateRiskExport(
  db: TenantDatabase,
  access: TenantAccess,
  format: RiskExportFormat,
  query: RiskExportQuery,
): Promise<RiskExportFile | "forbidden" | "module_disabled"> {
  const risks = await collectRisks(db, access, query);
  if (typeof risks === "string") {
    return risks;
  }
  if (format === "csv") {
    return {
      body: new TextEncoder().encode(risksToCsv(risks)),
      rowCount: risks.length,
      mime: "text/csv; charset=utf-8",
      extension: "csv",
    };
  }
  return {
    body: risksToPdf(access, risks),
    rowCount: Math.min(risks.length, PDF_MAX_LINES),
    mime: "application/pdf",
    extension: "pdf",
  };
}

export async function exportRisksCsv(
  db: TenantDatabase,
  access: TenantAccess,
  query: RiskExportQuery,
): Promise<string | "forbidden" | "module_disabled"> {
  const risks = await collectRisks(db, access, query);
  return typeof risks === "string" ? risks : risksToCsv(risks);
}

export async function exportRisksPdf(
  db: TenantDatabase,
  access: TenantAccess,
  query: RiskExportQuery,
): Promise<Uint8Array | "forbidden" | "module_disabled"> {
  const risks = await collectRisks(db, access, query);
  return typeof risks === "string" ? risks : risksToPdf(access, risks);
}
