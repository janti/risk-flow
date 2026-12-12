import { loadTenantAccess } from "@riskflow/auth";
import { listExportJobs, requestRiskExport } from "@riskflow/analytics";
import { ok } from "@riskflow/shared";
import { isErrorResponse, jsonError, requestIdFrom, requireAuthenticatedUser } from "../../../../../../lib/api-route";
import { getAppDatabase } from "../../../../../../lib/db";
import { exportErrorResponse } from "../../../../../../lib/export-error";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ tenantSlug: string }> },
): Promise<Response> {
  const requestId = requestIdFrom(request);
  const user = await requireAuthenticatedUser(request);
  if (isErrorResponse(user)) {
    return user;
  }

  const { tenantSlug } = await context.params;
  const db = getAppDatabase();
  const access = await loadTenantAccess(db, { authSubject: user.authSubject, tenantSlug });
  if (!access) {
    return jsonError(404, "not_found", "Resurssia ei löytynyt.", requestId);
  }

  const result = await listExportJobs(db, access);
  if (typeof result === "string") {
    return exportErrorResponse(result, requestId);
  }
  return Response.json(ok({ exports: result }, { requestId }));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ tenantSlug: string }> },
): Promise<Response> {
  const requestId = requestIdFrom(request);
  const user = await requireAuthenticatedUser(request);
  if (isErrorResponse(user)) {
    return user;
  }

  const { tenantSlug } = await context.params;
  const db = getAppDatabase();
  const access = await loadTenantAccess(db, { authSubject: user.authSubject, tenantSlug });
  if (!access) {
    return jsonError(404, "not_found", "Resurssia ei löytynyt.", requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "invalid_body", "Vientipyyntö on virheellinen.", requestId);
  }

  const result = await requestRiskExport(db, access, body, requestId);
  if (typeof result === "string") {
    return exportErrorResponse(result, requestId);
  }
  return Response.json(ok({ export: result }, { requestId }), {
    status: 202,
    headers: { Location: `/api/v1/tenants/${access.tenant.slug}/exports/${result.id}` },
  });
}
