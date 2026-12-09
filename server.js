import { startLocationTaxRefresh, stopLocationTaxRefresh } from "./src/server/modules/location-tax/location-tax-refresh.worker.js";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { createInspectionPdfWriter } from "./src/server/print/inspection-print-archive.service.js";
import { renderWorkorderDocument } from "./shared/workorder-template.js";
import {
  listOfficialWorkorderInventoryParts,
  mergeOfficialWorkorderParts,
} from "./src/server/print/workorder-print-projection.js";
import {
  applyManualPartEvidence,
  listWorkorderManualPartEvidence,
} from "./src/server/db/repositories/workorder-manual-part-evidence.repo.js";
import {
  canReadArchiveJob,
  safeArchiveJob,
  safeArchiveShare,
  scopeArchiveLedger,
} from "./src/server/print/archive-scope.js";
import {
  containedStoragePath,
  createArchivedWorkorderPrint,
  findArchivedPrintForWorkorder,
  listArchivedPrints,
  readArchivedPdf,
} from "./src/server/print/workorder-print-archive.service.js";
import { handleConfigApi } from "./src/server/routes/config.routes.js";
import { handleAdminApi } from "./src/server/routes/admin.routes.js";
import { handleIntegrationsApi } from "./src/server/routes/integrations.routes.js";
import { handleReportsApi } from "./src/server/routes/reports.routes.js";
import { handleAskApi } from "./src/server/routes/ask.routes.js";
import { startAskWorker } from "./src/server/modules/ask/ask-worker.js";
import { askWorkerDependencies } from "./src/server/modules/ask/ask-service.js";
import { handleMechanicApi } from "./src/server/routes/mechanic.routes.js";
import { handleOfficeApi } from "./src/server/routes/office.routes.js";
import { handlePartsHelperApi } from "./src/server/routes/parts-helper.routes.js";
import { handleSurveillanceApi } from "./src/server/routes/surveillance.routes.js";
import { handleVehiclesApi } from "./src/server/routes/vehicles.routes.js";
import { handleWorkorderDraftsApi } from "./src/server/routes/workorder-drafts.routes.js";
import { handleWorkorderPreferencesApi } from "./src/server/routes/workorder-preferences.routes.js";
import { handleWorkorderRepairCostsApi } from "./src/server/routes/workorder-repair-costs.routes.js";
import { handleWorkorderModulesApi } from "./src/server/routes/workorder-modules.routes.js";
import { handleHealthRoute } from "./src/server/routes/health.routes.js";
import { handleKioskApi } from "./src/server/routes/kiosk.routes.js";
import { handleProofreadingApi } from "./src/server/routes/proofreading.routes.js";
import { handleInvoiceExtractionApi } from "./src/server/routes/invoice-extraction.routes.js";
import { handleInventoryEventsApi } from "./src/server/modules/inventory/inventory-events.routes.js";
import { closeInventoryChangeFeed } from "./src/server/modules/inventory/inventory-change-feed.js";
import { handleInventoryApi } from "./src/server/routes/inventory.routes.js";
import { handlePartFulfillmentApi } from "./src/server/routes/part-fulfillment.routes.js";
import { handleInventoryUnitWorkorderApi } from "./src/server/routes/inventory-unit-workorder.routes.js";
import { handleInventoryReuseApi } from "./src/server/routes/inventory-reuse.routes.js";
import { handleInspectionsApi } from "./src/server/routes/inspections.routes.js";
import { handleProductModulesApi } from "./src/server/routes/product-modules.routes.js";
import { handleInspectionTemplatesApi } from "./src/server/routes/inspection-templates.routes.js";
import { handleServicePresetsApi } from "./src/server/routes/service-presets.routes.js";
import { handleLaborProductsApi } from "./src/server/routes/labor-products.routes.js";
import { handleActivityApi } from "./src/server/routes/activity.routes.js";
import { handleCustomerDocumentExportApi } from "./src/server/routes/customer-document-export.routes.js";
import { handleCustomerRepairPortalApi } from "./src/server/routes/customer-repair-portal.routes.js";
import { readCustomerRepairPortal } from "./src/server/modules/customer-repair-portal/customer-repair-portal.service.js";
import { handleCustomerDocumentsApi } from "./src/server/routes/customer-documents.routes.js";
import { handleCustomerPaymentsApi } from "./src/server/routes/customer-payments.routes.js";
import { handleServiceArrivalsApi } from "./src/server/routes/service-arrivals.routes.js";
import { handleServicePlansApi } from "./src/server/routes/service-plans.routes.js";
import { handleCustomerDirectoryApi } from "./src/server/routes/customer-directory.routes.js";
import { catalogUomConflictError } from "./src/server/modules/inventory/inventory.errors.js";
import { startInvoiceRetention, stopInvoiceRetention } from "./src/server/modules/invoice-extraction/invoice-retention.worker.js";
import { startInventoryCountRetention, stopInventoryCountRetention } from "./src/server/modules/inventory/inventory-count-retention.worker.js";
import { startInvoiceExtractionWorker, stopInvoiceExtractionWorker } from "./src/server/modules/invoice-extraction/invoice-extraction-background.worker.js";
import { startGlobalLayoutLearningWorker, stopGlobalLayoutLearningWorker } from "./src/server/modules/invoice-extraction/invoice-global-learning.worker.js";
import { handleOdooIntegrationApi } from "./src/server/integrations/odoo/odoo.routes.js";
import {
  isServiceIntegrationPath,
  resolveIntegrationRequestContext,
} from "./src/server/integrations/core/integration-auth.js";
import { IntegrationHttpError } from "./src/server/integrations/core/integration-errors.js";
import {
  startIntegrationWorker,
  stopIntegrationWorker,
} from "./src/server/integrations/core/integration-worker.js";
import {
  startSamsaraAutoSync,
  stopSamsaraAutoSync,
} from "./src/server/integrations/samsara/samsara.auto-sync.js";
import { closePool } from "./src/server/db/pool.js";
import { emitStructuredEvent, installGracefulShutdown, observeRequest } from "./src/server/operations/runtime.js";
import {
  AuthError,
  handleAuthApi,
  handleCurrentUserApi,
  permissionForRequest,
  requirePermission,
  requireWorkorderAccess,
  resolveRequestContext,
} from "./src/server/auth/index.js";
import { getLocationById } from "./src/server/db/repositories/locations.repo.js";
import {
  getWorkorderSerialSettings,
} from "./src/server/db/repositories/serial-counters.repo.js";
import { invalidRequest, resourceNotFound } from "./src/server/auth/errors.js";
import {
  SecurityHttpError,
  applyRateLimitHeaders,
  applySecurityHeaders,
  assertSameOriginMutation,
  createSensitiveRouteRateLimiter,
  deferSensitiveRateLimitUntilActor,
  readJsonBody,
} from "./src/server/security/index.js";
import { decodeLegacyPdfUpload, forcePdfFileName } from "./src/server/security/pdf-upload.js";
import { serveStaticFiles } from "./src/server/security/static-files.js";
import { companyRoleScope, effectiveCompanyRole } from "./src/server/auth/company-role.js";
import { authorizeCompanySettings } from "./src/server/security/company-settings.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 4173);
const storageRoot = resolve(process.env.WORKORDER_STORAGE_DIR || __dirname);
const dataDir = join(storageRoot, "data");
const outputDir = join(storageRoot, "printed-workorders");
const uploadDir = join(storageRoot, "uploaded-workorders");
const shareDir = join(storageRoot, "share-packages");
const tempDir = join(__dirname, ".tmp");
const ledgerPath = join(dataDir, "serial-ledger.json");
const frontendDistDir = join(__dirname, "frontend", "dist");
const frontendPublicDir = join(__dirname, "frontend", "public");

let ledgerQueue = Promise.resolve();
const sensitiveRouteRateLimiter = createSensitiveRouteRateLimiter();
const trustedOrigins = String(process.env.AUTH_TRUSTED_ORIGINS || "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
const trustedIpHeaders = process.env.NODE_ENV === "production"
  ? String(process.env.AUTH_IP_ADDRESS_HEADERS || "x-real-ip")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
  : [];

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body, null, 2));
}

async function sendPdfDownload(res, filePath, fileName) {
  const resolvedPath = resolve(filePath);
  const storageKey = relative(resolve(outputDir), resolvedPath);
  if (!containedStoragePath(outputDir, storageKey) || !existsSync(resolvedPath)) {
    sendJson(res, 404, { error: "PDF not found." });
    return;
  }

  const body = await readFile(resolvedPath);
  sendPdfBytes(res, body, fileName || basename(resolvedPath));
}

function sendPdfBytes(res, body, fileName) {
  const safeName = sanitizeFileName(fileName || "workorder.pdf");
  res.writeHead(200, {
    "content-type": "application/pdf",
    "content-length": Buffer.byteLength(body),
    "content-disposition": `attachment; filename="${safeName}"`,
    "cache-control": "no-store",
  });
  res.end(body);
}

function downloadNameForJob(job) {
  const serials = Array.isArray(job?.serials) ? job.serials.filter(Boolean) : [];
  if (serials.length === 1) return `${serials[0]}.pdf`;
  if (serials.length > 1) return `${serials[0]}_to_${serials.at(-1)}.pdf`;
  return basename(job?.pdfPath || "workorder.pdf");
}

function requestBodyLimit(req) {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  if (pathname === "/api/upload") return 75_000_000;
  if (pathname.endsWith("/messages")) return 12_000_000;
  if (pathname === "/api/office/invoice-extractions" || /^\/api\/office\/inventory\/purchasing\/[^/]+\/bills$/.test(pathname)) return 14_200_000;
  if (pathname === "/api/office/inventory/count-imports") return 6_500_000;
  return 1_000_000;
}

function readBody(req) {
  return readJsonBody(req, { maxBytes: requestBodyLimit(req) });
}

function run(command, args, options = {}) {
  return new Promise((resolveRun) => {
    execFile(command, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      resolveRun({ ok: !error, stdout, stderr, error });
    });
  });
}

function sanitizeCompanyId(name) {
  return String(name || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "default";
}

function sanitizeFileName(name) {
  return String(name || "workorders")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "workorders";
}

function clampInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(parsed, max));
}

async function ensureData() {
  await mkdir(dataDir, { recursive: true });
  await mkdir(outputDir, { recursive: true });
  await mkdir(uploadDir, { recursive: true });
  await mkdir(shareDir, { recursive: true });
  await mkdir(tempDir, { recursive: true });
}

async function loadLedger() {
  await ensureData();
  try {
    const raw = await readFile(ledgerPath, "utf8");
    return JSON.parse(raw);
  } catch {
    return { version: 2, companies: {}, workorders: {}, jobs: [], shares: [], activity: [] };
  }
}

function normalizeLedger(ledger) {
  ledger.version = 2;
  ledger.companies ||= {};
  ledger.workorders ||= {};
  ledger.jobs ||= [];
  ledger.shares ||= [];
  ledger.activity ||= [];
  for (const company of Object.values(ledger.companies)) {
    company.issued ||= [];
  }
  return ledger;
}

async function saveLedger(ledger) {
  await ensureData();
  const tempPath = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify(ledger, null, 2));
  await rename(tempPath, ledgerPath);
}

function withLedgerLock(work) {
  const next = ledgerQueue.then(work, work);
  ledgerQueue = next.catch(() => {});
  return next;
}

function companyView(company) {
  return {
    id: company.id,
    name: company.name,
    prefix: company.prefix,
    nextNumber: company.nextNumber,
    digits: company.digits,
    issuedCount: company.issued.length,
    lastIssuedAt: company.issued.at(-1)?.createdAt || null,
  };
}

function addActivity(ledger, type, details) {
  ledger.activity.unshift({
    id: crypto.randomUUID(),
    type,
    createdAt: new Date().toISOString(),
    ...details,
  });
  ledger.activity = ledger.activity.slice(0, 1000);
}

function publicWorkorder(workorder, { includeStoragePath = false } = {}) {
  return {
    id: workorder.id,
    serial: workorder.serial,
    companyId: workorder.companyId,
    companyName: workorder.companyName,
    createdAt: workorder.createdAt,
    generatedAt: workorder.generatedAt || null,
    printedAt: workorder.printedAt || null,
    uploadedAt: workorder.uploadedAt || null,
    uploadedBy: workorder.uploadedBy || "",
    originalFileName: workorder.originalFileName || "",
    ...(includeStoragePath ? { uploadedFilePath: workorder.uploadedFilePath || "" } : {}),
    status: workorder.uploadedAt ? "uploaded" : "waiting_upload",
    lastSharedAt: workorder.lastSharedAt || null,
    lastSharedTo: workorder.lastSharedTo || "",
    shareCount: workorder.shareCount || 0,
  };
}

async function operationalWorkorderPrintForm(workorder) {
  const saved = workorder.formData || {};
  const asset = workorder.asset || {};
  const mechanicName = workorder.mechanics?.map((mechanic) => mechanic.name).filter(Boolean).join(", ")
    || workorder.mechanic?.name
    || saved.mechanicName
    || "";
  const model = [asset.year, asset.make, asset.model].filter(Boolean).join(" ");

  const { serializedParts, aggregateParts } = workorder.locationId
    ? await listOfficialWorkorderInventoryParts({
      workorderId: workorder.id,
      companyId: workorder.companyId,
      locationId: workorder.locationId,
    })
    : { serializedParts: [], aggregateParts: [] };
  const manualEvidence = workorder.locationId
    ? await listWorkorderManualPartEvidence({
      workorderId: workorder.id,
      companyId: workorder.companyId,
      locationId: workorder.locationId,
      limit: 100,
    })
    : [];
  const manualParts = applyManualPartEvidence(saved.parts, manualEvidence);
  return {
    ...saved,
    companyName: saved.companyName || workorder.location?.name || "",
    unitNo: saved.unitNo || asset.unitNo || asset.name || "",
    unitType: saved.unitType || asset.unitType || "",
    licenseNo: saved.licenseNo || asset.licensePlate || "",
    mileage: saved.mileage || (asset.lastOdometerMiles ? String(Math.round(Number(asset.lastOdometerMiles))) : ""),
    model: saved.model || model,
    vinNo: saved.vinNo || asset.vin || "",
    mechanicConcern: saved.mechanicConcern || workorder.concern || "",
    mechanicName,
    officeNotes: workorder.officeNotes || saved.officeNotes || "",
    parts: mergeOfficialWorkorderParts(manualParts, serializedParts, aggregateParts),
  };
}

function ensureCompany(ledger, input) {
  const name = String(input.companyName || input.name || "Default Company").trim() || "Default Company";
  const id = String(input.companyId || sanitizeCompanyId(name));
  const existing = ledger.companies[id];
  if (existing) {
    existing.name = name;
    existing.prefix = String(input.prefix ?? existing.prefix ?? "WO-");
    existing.digits = clampInt(input.digits ?? existing.digits, 6, 1, 12);
    const requestedNext = Number.parseInt(input.nextNumber, 10);
    if (Number.isFinite(requestedNext) && requestedNext > existing.nextNumber) {
      existing.nextNumber = requestedNext;
    }
    return existing;
  }

  ledger.companies[id] = {
    id,
    name,
    prefix: String(input.prefix || "WO-"),
    nextNumber: clampInt(input.nextNumber, 1, 1, 999_999_999),
    digits: clampInt(input.digits, 6, 1, 12),
    issued: [],
  };
  return ledger.companies[id];
}

async function recordSerialAllocation(input, reservation) {
  return withLedgerLock(async () => {
    const ledger = normalizeLedger(await loadLedger());
    const company = ensureCompany(ledger, {
      ...input,
      companyId: reservation.companyId,
      prefix: reservation.prefix,
      nextNumber: reservation.nextNumber,
      digits: reservation.digits,
    });
    const now = new Date().toISOString();
    const jobId = crypto.randomUUID();
    const serials = reservation.serials.map((serial) => ({
      serial,
      number: Number(/\d+$/.exec(serial)?.[0] || 0),
    }));

    for (const entry of serials) {
      if (!company.issued.some((issued) => issued.serial === entry.serial)) {
        company.issued.push({
          serial: entry.serial,
          number: entry.number,
          jobId,
          createdAt: now,
        });
      }
      const existing = ledger.workorders[entry.serial];
      ledger.workorders[entry.serial] = {
        ...(existing || {}),
        id: existing?.id || crypto.randomUUID(),
        serial: entry.serial,
        number: entry.number,
        companyId: company.id,
        companyName: company.name,
        jobId,
        jobIds: [...new Set([...(existing?.jobIds || (existing?.jobId ? [existing.jobId] : [])), jobId])],
        createdAt: existing?.createdAt || now,
        generatedAt: existing?.generatedAt || null,
        printedAt: existing?.printedAt || null,
        uploadHistory: existing?.uploadHistory || [],
        shareHistory: existing?.shareHistory || [],
      };
    }
    company.nextNumber = reservation.nextNumber;

    const job = {
      id: jobId,
      companyId: company.id,
      companyName: company.name,
      locationId: input.locationId || null,
      workorderId: input.workorderId || null,
      serials: serials.map((entry) => entry.serial),
      createdAt: now,
      status: "allocated",
    };
    ledger.jobs.unshift(job);
    ledger.jobs = ledger.jobs.slice(0, 500);
    addActivity(ledger, "serials_allocated", {
      companyId: company.id,
      companyName: company.name,
      serials: serials.map((entry) => entry.serial),
      jobId,
    });
    await saveLedger(ledger);

    return { ledger, company, job, serials: serials.map((entry) => entry.serial) };
  });
}

async function printCompanyContext(requestContext, locationId = "") {
  const companyIds = companyRoleScope(requestContext, ["office", "admin"]).companyIds;
  if (!companyIds.length) throw invalidRequest("Your account is not assigned to a company.");
  if (!locationId) return { companyId: companyIds[0], location: null };

  const location = await getLocationById(locationId, companyIds);
  if (!location) throw resourceNotFound("Location");
  if (effectiveCompanyRole(requestContext, location.company_id) !== "admin" && !requestContext.locationIds?.has(locationId)) {
    throw resourceNotFound("Location");
  }
  return { companyId: location.company_id, location };
}

async function markPdfGenerated(jobId, pdfPath) {
  return withLedgerLock(async () => {
    const ledger = normalizeLedger(await loadLedger());
    const job = ledger.jobs.find((item) => item.id === jobId);
    if (!job) throw new Error("Generated PDF job was not found in the serial ledger.");

    const generatedAt = new Date().toISOString();
    Object.assign(job, {
      status: "generated",
      pdfPath,
      generatedAt,
      message: "PDF generated and saved.",
    });
    for (const serial of job.serials || []) {
      if (ledger.workorders[serial]) ledger.workorders[serial].generatedAt = generatedAt;
    }
    addActivity(ledger, "pdf_generated", {
      companyId: job.companyId,
      companyName: job.companyName,
      serials: job.serials || [],
      jobId,
      status: "generated",
    });
    await saveLedger(ledger);
    return job;
  });
}

function chromeExecutable() {
  const pathCandidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  const existingPath = pathCandidates.find((candidate) => existsSync(candidate));
  return existingPath || "google-chrome";
}

async function renderHtmlToPdf(htmlPath, pdfPath) {
  const userDataDir = join(tempDir, `chrome-${crypto.randomUUID()}`);
  await mkdir(userDataDir, { recursive: true });
  const result = await run(chromeExecutable(), [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-dev-shm-usage",
    "--disable-sync",
    "--noerrdialogs",
    "--no-first-run",
    "--no-default-browser-check",
    "--run-all-compositor-stages-before-draw",
    "--print-to-pdf-no-header",
    "--no-pdf-header-footer",
    `--user-data-dir=${userDataDir}`,
    `--print-to-pdf=${pdfPath}`,
    pathToFileURL(htmlPath).href,
  ], { timeout: 12_000 });
  await rm(userDataDir, { recursive: true, force: true });
  if (!result.ok && !existsSync(pdfPath)) {
    throw new Error(result.stderr || result.stdout || "Chrome failed to render workorder PDF.");
  }
}

async function writeWorkorderPdf(form, company, job, serials) {
  const date = new Date().toISOString().slice(0, 10);
  const companyDir = join(outputDir, sanitizeFileName(company.name));
  await mkdir(companyDir, { recursive: true });
  // The runtime temp directory is ephemeral and may be removed between startup
  // and a later print request. Recreate it at the point of use so printing does
  // not depend on startup-time filesystem state.
  await mkdir(tempDir, { recursive: true });
  const serialRange = serials.length === 1 ? serials[0] : `${serials[0]}_to_${serials.at(-1)}`;
  const artifactKey = job.artifactKey
    ? sanitizeFileName(job.artifactKey).slice(0, 96)
    : job.id.slice(0, 8);
  const filePath = join(companyDir, `${date}_${sanitizeFileName(serialRange)}_${artifactKey}.pdf`);
  const htmlPath = join(tempDir, `${artifactKey}.html`);
  await writeFile(htmlPath, renderWorkorderDocument(form, serials));
  try {
    await renderHtmlToPdf(htmlPath, filePath);
  } finally {
    await rm(htmlPath, { force: true });
  }
  return filePath;
}

const writeInspectionPdf=createInspectionPdfWriter({outputDir,tempDir,renderHtmlToPdf});

function dateInRange(value, from, to) {
  if (!value) return false;
  const day = value.slice(0, 10);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function filteredWorkorders(ledger, query, options = {}) {
  const from = query.get("from") || "";
  const to = query.get("to") || "";
  const companyId = query.get("companyId") || "";
  const status = query.get("status") || "";
  const dateField = query.get("dateField") || "createdAt";
  const rows = Object.values(ledger.workorders || {})
    .filter((workorder) => !companyId || workorder.companyId === companyId)
    .filter((workorder) => {
      if (!status) return true;
      if (status === "uploaded") return Boolean(workorder.uploadedAt);
      if (status === "waiting_upload") return !workorder.uploadedAt;
      return true;
    })
    .filter((workorder) => {
      if (!from && !to) return true;
      return dateInRange(workorder[dateField], from, to);
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return rows.map((workorder) => publicWorkorder(workorder, options));
}

async function uploadWorkorder(input, requestContext) {
  return withLedgerLock(async () => {
    const serial = String(input.serial || "").trim();
    if (!serial) throw new Error("Serial number required.");
    const { buffer, mimeType } = decodeLegacyPdfUpload(input.fileData);
    const ledger = normalizeLedger(await loadLedger());
    const workorder = ledger.workorders[serial];
    if (!workorder) throw new Error(`Serial ${serial} was not generated by this app.`);
    if (!scopeArchiveLedger(ledger, requestContext).workorders[serial]) throw resourceNotFound("Workorder");

    const now = new Date().toISOString();
    const companyDir = join(uploadDir, sanitizeFileName(workorder.companyName));
    await mkdir(companyDir, { recursive: true });
    const originalName = forcePdfFileName(input.fileName, serial);
    const fileName = `${sanitizeFileName(serial)}_${now.replace(/[:.]/g, "-")}.pdf`;
    const filePath = join(companyDir, fileName);
    await writeFile(filePath, buffer);

    workorder.uploadedAt = now;
    workorder.uploadedBy = String(input.uploadedBy || "").trim();
    workorder.originalFileName = originalName;
    workorder.uploadedFilePath = filePath;
    workorder.uploadedMimeType = mimeType;
    workorder.uploadHistory ||= [];
    workorder.uploadHistory.unshift({
      uploadedAt: now,
      uploadedBy: workorder.uploadedBy,
      originalFileName: workorder.originalFileName,
      uploadedFilePath: filePath,
      mimeType,
    });
    addActivity(ledger, "workorder_uploaded", {
      companyId: workorder.companyId,
      companyName: workorder.companyName,
      serials: [serial],
      uploadedBy: workorder.uploadedBy,
      fileName: workorder.originalFileName,
    });
    await saveLedger(ledger);
    return publicWorkorder(workorder);
  });
}

async function createShare(input, requestContext) {
  return withLedgerLock(async () => {
    const ledger = normalizeLedger(await loadLedger());
    const scopedLedger = scopeArchiveLedger(ledger, requestContext);
    const from = String(input.from || "").slice(0, 10);
    const to = String(input.to || "").slice(0, 10);
    const recipients = String(input.recipients || "").trim();
    if (!from || !to) throw new Error("Date range required.");
    if (!recipients) throw new Error("Recipient email required.");

    const query = new URLSearchParams({
      from,
      to,
      status: "uploaded",
      dateField: input.dateField === "uploadedAt" ? "uploadedAt" : "createdAt",
    });
    if (input.companyId) query.set("companyId", input.companyId);
    const rows = filteredWorkorders(scopedLedger, query, { includeStoragePath: true });
    if (!rows.length) throw new Error("No uploaded workorders found in this date range.");
    const shareCompanyIds = [...new Set(rows.map((row) => row.companyId).filter(Boolean))];
    if (shareCompanyIds.length !== 1) throw invalidRequest("Share one company at a time.");

    const now = new Date().toISOString();
    const shareId = crypto.randomUUID();
    const folder = join(shareDir, `${from}_to_${to}_${shareId.slice(0, 8)}`);
    await mkdir(folder, { recursive: true });
    const manifestRows = [
      "serial,company,createdAt,uploadedAt,uploadedBy,fileName,filePath",
      ...rows.map((row) => [
        row.serial,
        row.companyName,
        row.createdAt,
        row.uploadedAt,
        row.uploadedBy,
        row.originalFileName,
        row.uploadedFilePath,
      ].map((value) => `"${String(value || "").replaceAll('"', '""')}"`).join(",")),
    ].join("\n");
    await writeFile(join(folder, "manifest.csv"), manifestRows);
    await writeFile(join(folder, "manifest.json"), JSON.stringify(rows, null, 2));

    for (const row of rows) {
      if (!row.uploadedFilePath) continue;
      const destination = join(folder, `${sanitizeFileName(row.serial)}_${sanitizeFileName(row.originalFileName || "workorder.pdf")}`);
      await copyFile(row.uploadedFilePath, destination);
    }

    const share = {
      id: shareId,
      from,
      to,
      dateField: input.dateField === "uploadedAt" ? "uploadedAt" : "createdAt",
      companyId: shareCompanyIds[0],
      recipients,
      note: String(input.note || "").trim(),
      serials: rows.map((row) => row.serial),
      packagePath: folder,
      createdAt: now,
      emailStatus: "prepared",
      emailedAt: now,
    };
    ledger.shares.unshift(share);
    ledger.shares = ledger.shares.slice(0, 500);

    for (const serial of share.serials) {
      const workorder = ledger.workorders[serial];
      if (!workorder) continue;
      workorder.lastSharedAt = now;
      workorder.lastSharedTo = recipients;
      workorder.shareCount = (workorder.shareCount || 0) + 1;
      workorder.shareHistory ||= [];
      workorder.shareHistory.unshift({
        shareId,
        recipients,
        sharedAt: now,
        packagePath: folder,
      });
    }

    addActivity(ledger, "share_prepared", {
      serials: share.serials,
      recipients,
      from,
      to,
      packagePath: folder,
    });
    await saveLedger(ledger);
    return share;
  });
}

async function serveStatic(req, res) {
  await serveStaticFiles(req, res, { frontendDistDir, frontendPublicDir });
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const deferActorRateLimit = deferSensitiveRateLimitUntilActor(req.method, url.pathname);
  const rateLimit = deferActorRateLimit
    ? { policy: null, result: null }
    : sensitiveRouteRateLimiter.check(req, url, { trustedIpHeaders });
  applyRateLimitHeaders(res, rateLimit.result);

  if (await handleAuthApi(req, res, url)) return;
  if (await handleCurrentUserApi(req, res, url, { sendJson, resolveRequestContext })) return;

  if (isServiceIntegrationPath(url.pathname)) {
    const integrationContext = await resolveIntegrationRequestContext(req);
    const handled = await handleOdooIntegrationApi(req, res, url, {
      sendJson,
      readBody,
      integrationContext,
    });
    if (!handled) sendJson(res, 404, {
      error: {
        code: "INTEGRATION_ROUTE_NOT_FOUND",
        message: "Integration route not found.",
        requestId: req.requestId,
      },
    });
    return;
  }

  assertSameOriginMutation(req, {
    allowedOrigins: trustedOrigins,
    allowMissingOrigin: process.env.NODE_ENV !== "production",
    publicOrigin: process.env.BETTER_AUTH_URL,
  });

  const requiredPermission = permissionForRequest(req.method, url.pathname);
  let requestContext = null;
  if (requiredPermission) {
    requestContext = await resolveRequestContext(req);
    requirePermission(requestContext, requiredPermission);
  }
  if (deferActorRateLimit) {
    const actorRateLimit = sensitiveRouteRateLimiter.check(req, url, {
      actorId: requestContext?.actor?.id,
      trustedIpHeaders,
    });
    applyRateLimitHeaders(res, actorRateLimit.result);
  }

  const helpers = {
    sendJson,
    sendPdfBytes,
    readBody,
    requestContext,
    emitAdministrativeAuditEvent: emitStructuredEvent,
    inspectionPrintDependencies:{outputDir,readFile,removeFile:(filePath)=>rm(filePath,{force:true}),writePdf:writeInspectionPdf},
  };

  if (await handleAdminApi(req, res, url, helpers)) return;
  if (await handleProductModulesApi(req, res, url, helpers)) return;
  if (await handleServicePresetsApi(req, res, url, helpers)) return;
  if (await handleInspectionTemplatesApi(req, res, url, helpers)) return;
  if (await handleKioskApi(req, res, url, helpers)) return;
  if (await handleConfigApi(req, res, url, helpers)) return;
  if (await handleCustomerDocumentExportApi(req, res, url, helpers, { renderHtmlToPdf, tempDir, readRepairPortal: readCustomerRepairPortal })) return;
  if (await handleCustomerRepairPortalApi(req, res, url, helpers)) return;
  if (await handleCustomerDocumentsApi(req, res, url, helpers)) return;
  if (await handleCustomerPaymentsApi(req, res, url, helpers, { renderHtmlToPdf, tempDir })) return;
  if (await handleServicePlansApi(req, res, url, helpers)) return;
    if (await handleServiceArrivalsApi(req, res, url, helpers)) return;
  if (await handleCustomerDirectoryApi(req, res, url, helpers)) return;
  if (await handleVehiclesApi(req, res, url, helpers)) return;
  if (await handleIntegrationsApi(req, res, url, helpers)) return;
  if (await handleReportsApi(req, res, url, helpers, { renderHtmlToPdf, tempDir })) return;
  if (await handleAskApi(req, res, url, helpers, { renderHtmlToPdf, tempDir })) return;
  if (await handleMechanicApi(req, res, url, helpers)) return;
  if (await handleInventoryUnitWorkorderApi(req, res, url, helpers)) return;
  if (await handleInventoryReuseApi(req, res, url, helpers)) return;
  if (await handleInventoryEventsApi(req, res, url, helpers)) return;
  if (await handleOfficeApi(req, res, url, helpers)) return;
  if (await handlePartFulfillmentApi(req, res, url, helpers)) return;
  if (await handleInventoryApi(req, res, url, helpers)) return;
  if (await handleInvoiceExtractionApi(req, res, url, helpers)) return;
  if (await handleSurveillanceApi(req, res, url, helpers)) return;
  if (await handleWorkorderModulesApi(req, res, url, helpers)) return;
  if (await handleLaborProductsApi(req, res, url, helpers)) return;
  if (await handlePartsHelperApi(req, res, url, helpers)) return;
  if (await handleProofreadingApi(req, res, url, helpers)) return;
  if (await handleWorkorderDraftsApi(req, res, url, helpers)) return;
  if (await handleWorkorderPreferencesApi(req, res, url, helpers)) return;
  if (await handleWorkorderRepairCostsApi(req, res, url, helpers)) return;
  if (await handleActivityApi(req, res, url, helpers)) return;
  if (await handleInspectionsApi(req, res, url, helpers)) return;

  const printArchiveLookupMatch = /^\/api\/workorders\/([^/]+)\/print-archives$/.exec(url.pathname);
  if (req.method === "GET" && printArchiveLookupMatch) {
    const workorderId = decodeURIComponent(printArchiveLookupMatch[1]);
    const artifactKind = url.searchParams.get("artifactKind") || "original";
    const archive = await findArchivedPrintForWorkorder(workorderId, artifactKind, requestContext, {
      requireWorkorderAccess,
    });
    sendJson(res, 200, { archive });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    const ledger = scopeArchiveLedger(normalizeLedger(await loadLedger()), requestContext);
    const archivedPrints = await listArchivedPrints(requestContext);
    sendJson(res, 200, {
      companies: Object.values(ledger.companies).filter((company) => requestContext.companyIds?.has(company.id)).map(companyView),
      workorders: filteredWorkorders(ledger, url.searchParams),
      jobs: [...archivedPrints, ...ledger.jobs.slice(0, 50).map(safeArchiveJob)]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 50),
      shares: ledger.shares.slice(0, 50).map(safeArchiveShare),
      activity: ledger.activity.slice(0, 100),
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/workorders") {
    const ledger = scopeArchiveLedger(normalizeLedger(await loadLedger()), requestContext);
    sendJson(res, 200, { workorders: filteredWorkorders(ledger, url.searchParams) });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/print-settings") {
    const selected = await printCompanyContext(requestContext, url.searchParams.get("locationId") || "");
    sendJson(res, 200, await getWorkorderSerialSettings(selected.companyId));
    return;
  }

  const pdfMatch = /^\/api\/jobs\/([^/]+)\/pdf$/.exec(url.pathname);
  if (req.method === "GET" && pdfMatch) {
    const jobId = decodeURIComponent(pdfMatch[1]);
    try {
      const archived = await readArchivedPdf(jobId, requestContext, {
        outputDir,
        readFile,
        requireWorkorderAccess,
      });
      sendPdfBytes(res, archived.bytes, archived.fileName);
      return;
    } catch (error) {
      if (!(error instanceof AuthError && error.statusCode === 404)) throw error;
    }
    const ledger = normalizeLedger(await loadLedger());
    const job = ledger.jobs.find((entry) => entry.id === jobId);
    if (!job?.pdfPath) {
      sendJson(res, 404, { error: "PDF not found for this print job." });
      return;
    }
    if (!canReadArchiveJob(requestContext, job)) throw resourceNotFound("Print job");
    if (job.workorderId) {
      await requireWorkorderAccess(requestContext, job.workorderId);
    } else if (job.locationId && effectiveCompanyRole(requestContext, job.companyId) !== "admin" && !requestContext.locationIds?.has(job.locationId)) {
      throw resourceNotFound("Print job");
    }

    await sendPdfDownload(res, job.pdfPath, downloadNameForJob(job));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/companies") {
    const input = authorizeCompanySettings(requestContext, await readBody(req));
    const result = await withLedgerLock(async () => {
      const ledger = normalizeLedger(await loadLedger());
      const company = ensureCompany(ledger, input);
      addActivity(ledger, "company_saved", {
        companyId: company.id,
        companyName: company.name,
      });
      await saveLedger(ledger);
      return companyView(company);
    });
    sendJson(res, 200, result);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/print") {
    const input = await readBody(req);
    const result = await createArchivedWorkorderPrint(input, requestContext, {
      outputDir,
      readFile,
      requireWorkorderAccess,
      buildPrintForm: operationalWorkorderPrintForm,
      writePdf: (form, workorder, archive, copyCount) => writeWorkorderPdf(
        form,
        { name: workorder.location?.name || form.companyName || "Workorders" },
        { ...archive, artifactKey: `${archive.id}-${archive.leaseToken}` },
        Array.from({ length: copyCount }, () => workorder.serial),
      ),
    });
    const settings = await getWorkorderSerialSettings(result.archive.companyId);

    sendJson(res, 200, {
      ok: true,
      status: result.replayed ? "existing" : "generated",
      message: result.replayed ? "Existing immutable PDF archive returned." : "PDF generated and archived. Open it to print with your browser.",
      jobId: result.archive.id,
      archive: result.archive,
      serials: Array.from({ length: result.archive.snapshot.copyCount }, () => result.archive.workorderSerial),
      nextNumber: settings.nextNumber,
      downloadUrl: `/api/jobs/${encodeURIComponent(result.archive.id)}/pdf`,
      printForm: result.form,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/upload") {
    sendJson(res, 200, await uploadWorkorder(await readBody(req), requestContext));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/share") {
    sendJson(res, 200, await createShare(await readBody(req), requestContext));
    return;
  }

  sendJson(res, 404, { error: "Unknown API route" });
}

const server = createServer(async (req, res) => {
  applySecurityHeaders(res);
  observeRequest(req, res);
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (await handleHealthRoute(req, res, url, { sendJson })) {
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res);
    } else {
      await serveStatic(req, res);
    }
  } catch (error) {
    const catalogUomConflict = catalogUomConflictError(error);
    if (catalogUomConflict) {
      sendJson(res, catalogUomConflict.statusCode, {
        error: catalogUomConflict.message,
        code: catalogUomConflict.code,
        retryable: catalogUomConflict.retryable,
      });
      return;
    }
    if (error instanceof IntegrationHttpError) {
      sendJson(res, error.statusCode, {
        error: {
          code: error.code,
          message: error.message,
          requestId: req.requestId,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      });
      return;
    }
    if (error instanceof AuthError) {
      sendJson(res, error.statusCode, { error: error.message, code: error.code });
      return;
    }
    if (error instanceof SecurityHttpError) {
      if (error.result) applyRateLimitHeaders(res, error.result);
      sendJson(res, error.statusCode, { error: error.message, code: error.code });
      return;
    }
    if (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500) {
      sendJson(res, error.statusCode, { error: error.message, code: error.code || "request_error" });
      return;
    }
    console.error(JSON.stringify({
      type: "request_error",
      requestId: req.requestId,
      method: req.method,
      path: new URL(req.url, `http://${req.headers.host}`).pathname,
      errorName: error.name || "Error",
      errorCode: error.code || null,
      message: error.message,
    }));
    const message = process.env.NODE_ENV === "production"
      ? "The request could not be completed."
      : error.message;
    sendJson(res, 500, { error: message, code: "internal_error" });
  }
});

let stopAskWorker = () => {};
server.listen(port, process.env.HOST || "0.0.0.0", () => {
  console.log(`Workorder generator running at http://localhost:${port}`);
  startIntegrationWorker();
  startSamsaraAutoSync();
  startInvoiceRetention();
  startLocationTaxRefresh();
  startInventoryCountRetention();
  startInvoiceExtractionWorker();
  startGlobalLayoutLearningWorker();
  stopAskWorker = startAskWorker(askWorkerDependencies());
});

installGracefulShutdown(server, {
  closeDatabase: closePool,
  stopBackgroundJobs: () => {
    stopAskWorker();
    closeInventoryChangeFeed();
    stopSamsaraAutoSync();
    stopIntegrationWorker();
    stopInvoiceRetention();
    stopLocationTaxRefresh();
    stopInventoryCountRetention();
    stopInvoiceExtractionWorker();
    stopGlobalLayoutLearningWorker();
  },
});
