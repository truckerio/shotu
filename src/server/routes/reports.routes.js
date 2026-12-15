import { z, ZodError } from "zod";
import { AuthError } from "../auth/errors.js";
import { runReport } from "../modules/reports/reports.service.js";
import { askReport } from "../modules/reports/reports-ask.service.js";
import { InventoryError } from "../modules/inventory/inventory.errors.js";
import { reportCsv, reportXlsx, renderReportPdf } from "../print/report-export.service.js";
import { reportExportFormats, reportExportMime } from "../print/report-workbook.js";

const exportRequest = z.object({ definition: z.unknown(), expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/), format: z.enum(reportExportFormats) }).strict();

export async function handleReportsApi(req, res, url, helpers, dependencies = {}) {
  if (req.method !== "POST" || !["/api/office/reports/run", "/api/office/reports/ask", "/api/office/reports/export"].includes(url.pathname)) return false;
  try {
    const input = await helpers.readBody(req);
    res.setHeader("cache-control", "private, no-store");
    if (url.pathname.endsWith("/ask")) {
      helpers.sendJson(res, 200, await (dependencies.askReport || askReport)(input, helpers.requestContext, dependencies));
    } else if (url.pathname.endsWith("/run")) {
      helpers.sendJson(res, 200, await (dependencies.runReport || runReport)(input, helpers.requestContext, dependencies));
    } else {
      const request = exportRequest.parse(input);
      // Reauthorize and check the complete filtered result, as customer document exports do.
      const result = await (dependencies.runReport || runReport)(request.definition, helpers.requestContext, { ...dependencies, fullExport: true });
      if (result.export.contentHash !== request.expectedContentHash) throw new AuthError(409, "REPORT_EXPORT_STALE", "The report changed. Refresh it before downloading.");
      const bytes = request.format === "xlsx" ? await reportXlsx(result)
        : request.format === "csv" ? Buffer.from(reportCsv(result), "utf8") : await (dependencies.renderPdf || renderReportPdf)(result, dependencies);
      res.writeHead(200, { "content-type": reportExportMime[request.format],
        "content-disposition": `attachment; filename="received-purchases.${request.format}"`,
        "content-length": bytes.length, "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
      res.end(bytes);
    }
    return true;
  } catch (error) {
    if (error instanceof InventoryError) {
      helpers.sendJson(res, error.statusCode, { error: error.message, code: error.code, retryable: error.retryable });
      return true;
    }
    if (!(error instanceof ZodError)) throw error;
    helpers.sendJson(res, 400, { error: "Check the report filters and try again.", code: "REPORT_REQUEST_INVALID" });
    return true;
  }
}
