export function currentRouteParams() {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

export function replaceRouteSearch(search = "") {
  if (typeof window === "undefined") return;
  window.history.replaceState({}, "", `${window.location.pathname}${search}`);
}

export function sharedReportSearch(id) {
  return `?${new URLSearchParams({ view: "inventory", adminView: "inventory", inventorySection: "reports", reportTab: "reports", reportShared: id })}`;
}

export function sharedReportReturnTarget(search) {
  const id = new URLSearchParams(search).get("reportShared");
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || "") ? `/${sharedReportSearch(id)}` : "";
}

const REPORT_ROUTE_KEYS = ["reportShared", "reportPin", "reportLocation", "reportTab", "reportView", "reportFrom", "reportTo", "reportPart", "reportPartName", "reportSupplier", "reportMin", "reportCurrency", "reportPage", "reportThreshold", "reportNetDays"];

export function reportRouteState(value = currentRouteParams(), locations = []) {
  const get = typeof value?.get === "function" ? (key) => value.get(key) : (key) => value?.[key];
  const requestedLocation = get("reportLocation") || "";
  const knownLocation = locations.find((location) => location.id === requestedLocation);
  const hasExplicitUnavailableLocation = Boolean(requestedLocation && !knownLocation);
  return {
    sharedId: get("reportShared") || "",
    pinId: get("reportPin") || "",
    locationId: knownLocation?.id || (!requestedLocation ? locations[0]?.id || "" : ""),
    unavailableLocation: hasExplicitUnavailableLocation,
    tab: get("reportTab") === "ask" ? "ask" : "reports",
    view: ["overview", "purchases", "trend", "expensive", "prices", "stock", "stock-cost", "low-stock", "overdue-invoices"].includes(get("reportView")) ? get("reportView") : "overview",
    from: get("reportFrom") || "",
    to: get("reportTo") || "",
    partId: get("reportPart") || "",
    partQuery: get("reportPartName") || "",
    supplierId: get("reportSupplier") || "",
    threshold: get("reportThreshold") || "",
    netDays: get("reportNetDays") || "",
    minUnitPrice: get("reportMin") || "",
    currency: get("reportCurrency") || "",
    page: Math.max(1, Number.parseInt(get("reportPage") || "1", 10) || 1),
  };
}

export function replaceReportRoute(next = {}) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const key of REPORT_ROUTE_KEYS) {
    const value = next[key] ?? next[{
      reportShared: "sharedId", reportPin: "pinId", reportLocation: "locationId", reportTab: "tab", reportView: "view", reportFrom: "from", reportTo: "to",
      reportPart: "partId", reportPartName: "partQuery", reportSupplier: "supplierId", reportMin: "minUnitPrice", reportThreshold: "threshold", reportNetDays: "netDays", reportCurrency: "currency", reportPage: "page",
    }[key]];
    if (value === undefined || value === null || value === "" || (key === "reportPage" && Number(value) === 1)) url.searchParams.delete(key);
    else url.searchParams.set(key, String(value));
  }
  window.history.replaceState(window.history.state, "", url);
}

const INSPECTION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function inspectionReturnContext(value = currentRouteParams()) {
  const read = typeof value?.get === "function"
    ? (key) => value.get(key)
    : (key) => value?.[key];
  const inspectionId = read("inspectionId") || read("inspection");
  const anchor = read("anchor");
  if (read("from") !== "inspection" || !["summary", "reinspect"].includes(anchor) || !INSPECTION_ID_PATTERN.test(inspectionId || "")) {
    return null;
  }
  return { from: "inspection", inspectionId, anchor };
}

function inspectionReturnSearch(inspectionReturn) {
  const context = inspectionReturnContext(inspectionReturn);
  return context ? `&from=inspection&inspection=${encodeURIComponent(context.inspectionId)}&anchor=${context.anchor}` : "";
}

export function inspectionWorkspaceSearch(role, inspectionId, anchor = "summary") {
  return workspaceSearchForRole(role, { inspectionReturn: { from: "inspection", inspectionId, anchor } });
}

export function inspectionQueueRequested(value = currentRouteParams()) {
  return value.get("inspectionView") === "list";
}

export function inspectionQueueSearch(role) {
  const search = workspaceSearchForRole(role);
  return `${search}${search ? "&" : "?"}inspectionView=list`;
}

export function workorderDetailSearch(workorderId, section = "", { partRequestId = "", inspectionReturn = null } = {}) {
  const encodedId = encodeURIComponent(workorderId);
  const sectionQuery = section && section !== "work"
    ? `&section=${encodeURIComponent(section)}`
    : "";
  const partRequestQuery = partRequestId
    ? `&partRequest=${encodeURIComponent(partRequestId)}`
    : "";
  // Workorder hydration rewrites the URL before the service panel loads.
  const route = currentRouteParams();
  const date = section === "parts" && route.get("workorder") === workorderId && route.get("laborDate");
  const laborQuery = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `&laborDate=${date}` : "";
  const planId = section === "service" && route.get("workorder") === workorderId && route.get("servicePlanId");
  const planQuery = planId ? `&servicePlanId=${encodeURIComponent(planId)}` : "";
  return `?workorder=${encodedId}${sectionQuery}${planQuery}${laborQuery}${partRequestQuery}${inspectionReturnSearch(inspectionReturn)}`;
}

export function createWorkorderSearch(draftId = "") {
  return draftId
    ? `?view=create&draft=${encodeURIComponent(draftId)}`
    : "?view=create";
}

export function draftsSearch() {
  return "?view=drafts";
}

export function defaultWorkspaceForRole(role) {
  if (role === "admin") return "admin";
  if (role === "surveillance") return "surveillance";
  if (role === "mechanic") return "mechanic";
  return "office";
}

// Detail/create navigation has a stable landing view per role. Admins own
// several workspace views; operations is the workorder queue and therefore
// the only correct destination for the workorder back action.
export function workspaceSearchForRole(role, { inspectionReturn = null } = {}) {
  const returnQuery = inspectionReturnSearch(inspectionReturn);
  if (role === "admin") return `?adminView=operations${returnQuery}`;
  return returnQuery ? `?${returnQuery.slice(1)}` : "";
}

export function readInitialWorkspace(actor) {
  const params = currentRouteParams();
  if ((actor.role === "office" || actor.role === "admin") && (params.has("workorder") || params.get("view") === "create")) return "generator";
  if (actor.role === "mechanic" && (params.has("workorder") || params.get("view") === "create")) return "generator";
  return defaultWorkspaceForRole(actor.role);
}

export function routeStartsLoading() {
  const params = currentRouteParams();
  return params.has("workorder") || params.has("draft");
}
