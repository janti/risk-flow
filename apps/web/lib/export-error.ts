import type { ExportJobError } from "@riskflow/analytics";
import { jsonError } from "./api-route";
import { serviceErrorResponse } from "./service-error";

export function exportErrorResponse(result: ExportJobError, requestId: string): Response {
  if (result === "too_many_exports") {
    return jsonError(
      429,
      "too_many_exports",
      "Liian monta vientiä on jo jonossa. Odota niiden valmistumista.",
      requestId,
    );
  }
  if (result === "not_ready") {
    return jsonError(409, "not_ready", "Vienti ei ole vielä valmis.", requestId);
  }
  if (result === "expired") {
    return jsonError(
      410,
      "expired",
      "Vientitiedosto on vanhentunut. Pyydä uusi vienti.",
      requestId,
    );
  }
  return serviceErrorResponse(result, requestId, "Vientipyyntö on virheellinen.");
}
