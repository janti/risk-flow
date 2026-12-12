import { loadTenantAccess } from "@riskflow/auth";
import { getExportJob } from "@riskflow/analytics";
import { ok } from "@riskflow/shared";
import { isErrorResponse, jsonError, requestIdFrom, requireAuthenticatedUser } from "../../../../../../../lib/api-route";
import { getAppDatabase } from "../../../../../../../lib/db";
import { exportErrorResponse } from "../../../../../../../lib/export-error";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ tenantSlug: string; exportId: string }> },
): Promise<Response> {
  const requestId = requestIdFrom(request);
  const user = await requireAuthenticatedUser(request);
  if (isErrorResponse(user)) {
    return user;
  }

  const { tenantSlug, exportId } = await context.params;
  const db = getAppDatabase();
  const access = await loadTenantAccess(db, { authSubject: user.authSubject, tenantSlug });
  if (!access) {
    return jsonError(404, "not_found", "Resurssia ei löytynyt.", requestId);
  }

  const result = await getExportJob(db, access, exportId);
  if (typeof result === "string") {
    return exportErrorResponse(result, requestId);
  }
  return Response.json(ok({ export: result }, { requestId }), {
    headers: { "Cache-Control": "no-store" },
  });
}
