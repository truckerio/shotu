import assert from "node:assert/strict";
import test from "node:test";
import {
  createWorkorderSearch,
  defaultWorkspaceForRole,
  draftsSearch,
  inspectionReturnContext,
  inspectionWorkspaceSearch,
  inspectionQueueRequested,
  inspectionQueueSearch,
  readInitialWorkspace,
  reportRouteState,
  routeStartsLoading,
  workspaceSearchForRole,
  workorderDetailSearch,
  sharedReportReturnTarget,
} from "./route-state.js";

test("report route state restores only an accessible shop and preserves report filters", () => {
  const shops = [{ id: "first" }, { id: "second" }];
  assert.deepEqual(reportRouteState(new URLSearchParams("reportLocation=second&reportView=prices&reportPart=part-1&reportPage=3"), shops), {
    sharedId: "", pinId: "", locationId: "second", unavailableLocation: false, tab: "reports", view: "prices", from: "", to: "", partId: "part-1", partQuery: "", supplierId: "", minUnitPrice: "", threshold: "", netDays: "", currency: "", page: 3,
  });
  assert.equal(reportRouteState(new URLSearchParams("reportLocation=missing"), shops).locationId, "");
  assert.equal(reportRouteState(new URLSearchParams("reportLocation=missing"), shops).unavailableLocation, true);
  assert.equal(reportRouteState(new URLSearchParams(), shops).locationId, "first");
  assert.equal(reportRouteState(new URLSearchParams("reportView=stock-cost"), shops).view, "stock-cost");
});

test("inspection queue routes retain the list view without any detail return context", () => {
  for (const role of ["admin", "office", "mechanic", "surveillance"]) {
    const params = new URLSearchParams(inspectionQueueSearch(role));
    assert.equal(inspectionQueueRequested(params), true);
    assert.equal(inspectionReturnContext(params), null);
    for (const key of ["inspection", "inspectionId", "from", "anchor"]) assert.equal(params.has(key), false);
    assert.equal(params.get("adminView"), role === "admin" ? "operations" : null);
  }
  assert.equal(inspectionQueueRequested(new URLSearchParams("inspectionView=other")), false);
});

test("route search builders preserve detail and draft URL contracts", () => {
  assert.equal(workorderDetailSearch("wo 1"), "?workorder=wo%201");
  assert.equal(workorderDetailSearch("wo 1", "activity"), "?workorder=wo%201&section=activity");
  assert.equal(
    workorderDetailSearch("wo 1", "parts", { partRequestId: "request 2" }),
    "?workorder=wo%201&section=parts&partRequest=request%202",
  );
  assert.equal(createWorkorderSearch(), "?view=create");
  assert.equal(createWorkorderSearch("draft 1"), "?view=create&draft=draft%201");
  assert.equal(draftsSearch(), "?view=drafts");
});

test("inspection Summary workorder routes retain only a valid completed-inspection return context", () => {
  const inspectionId = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(
    workorderDetailSearch("wo 1", "", { inspectionReturn: { from: "inspection", inspectionId, anchor: "summary" } }),
    `?workorder=wo%201&from=inspection&inspection=${inspectionId}&anchor=summary`,
  );
  assert.deepEqual(
    inspectionReturnContext(new URLSearchParams(`from=inspection&inspection=${inspectionId}&anchor=summary`)),
    { from: "inspection", inspectionId, anchor: "summary" },
  );
  assert.equal(
    workspaceSearchForRole("admin", { inspectionReturn: { from: "inspection", inspectionId, anchor: "summary" } }),
    `?adminView=operations&from=inspection&inspection=${inspectionId}&anchor=summary`,
  );
  assert.equal(
    workspaceSearchForRole("mechanic", { inspectionReturn: { from: "inspection", inspectionId, anchor: "summary" } }),
    `?from=inspection&inspection=${inspectionId}&anchor=summary`,
  );
  assert.equal(inspectionReturnContext(new URLSearchParams("from=inspection&inspection=not-an-id&anchor=summary")), null);
  assert.equal(inspectionReturnContext(new URLSearchParams(`from=other&inspection=${inspectionId}&anchor=summary`)), null);
  assert.equal(workspaceSearchForRole("office", { inspectionReturn: { from: "inspection", inspectionId: "not-an-id", anchor: "summary" } }), "");
  assert.equal(
    inspectionWorkspaceSearch("office", inspectionId, "reinspect"),
    `?from=inspection&inspection=${inspectionId}&anchor=reinspect`,
  );
});

test("parsed inspection context round-trips through workorder and workspace navigation", () => {
  const inspectionId = "123e4567-e89b-42d3-a456-426614174000";
  const source = new URLSearchParams(`from=inspection&inspection=${inspectionId}&anchor=summary`);
  const context = inspectionReturnContext(source);
  const workorderSearch = workorderDetailSearch("workorder-1", "assignment", { inspectionReturn: context });
  const returnedContext = inspectionReturnContext(new URLSearchParams(workorderSearch));
  assert.deepEqual(returnedContext, context);
  assert.equal(workspaceSearchForRole("admin", { inspectionReturn: returnedContext }), `?adminView=operations&from=inspection&inspection=${inspectionId}&anchor=summary`);
  assert.equal(workspaceSearchForRole("office", { inspectionReturn: returnedContext }), `?from=inspection&inspection=${inspectionId}&anchor=summary`);
});

test("initial workspace follows role and URL ownership", () => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { search: "?workorder=wo-1" } };
  assert.equal(readInitialWorkspace({ role: "mechanic" }), "generator");
  assert.equal(readInitialWorkspace({ role: "office" }), "generator");
  assert.equal(routeStartsLoading(), true);

  globalThis.window = { location: { search: "" } };
  assert.equal(readInitialWorkspace({ role: "admin" }), "admin");
  assert.equal(readInitialWorkspace({ role: "surveillance" }), "surveillance");
  assert.equal(readInitialWorkspace({ role: "mechanic" }), "mechanic");
  assert.equal(readInitialWorkspace({ role: "office" }), "office");
  assert.equal(routeStartsLoading(), false);
  globalThis.window = previousWindow;
});

test("fallback navigation returns every role to its own workspace", () => {
  assert.equal(defaultWorkspaceForRole("admin"), "admin");
  assert.equal(defaultWorkspaceForRole("surveillance"), "surveillance");
  assert.equal(defaultWorkspaceForRole("mechanic"), "mechanic");
  assert.equal(defaultWorkspaceForRole("office"), "office");
});

test("workorder back navigation returns admins to Operations", () => {
  assert.equal(workspaceSearchForRole("admin"), "?adminView=operations");
  assert.equal(workspaceSearchForRole("office"), "");
  assert.equal(workspaceSearchForRole("mechanic"), "");
});

test("pinned report route retains built-in scope and selection separately", () => {
  const state = reportRouteState(new URLSearchParams("reportPin=pin-one&reportView=prices&reportSupplier=supplier&reportFrom=2026-12-01"), [{id:"yard"}]);
  assert.equal(state.pinId, "pin-one");
  assert.equal(state.view, "prices");
  assert.equal(state.supplierId, "supplier");
  assert.equal(state.from, "2026-12-01");
});


test("shared report links preserve a valid report across sign in and drop unrelated routing values", () => {
  const id = "13738b5b-3121-4a81-aeda-9b5d2ef1024c";
  const target = sharedReportReturnTarget(`?reportShared=${id}&returnTo=https://elsewhere.example&reportTab=ask`);
  const url = new URL(target, "https://workorders.example");
  assert.equal(url.origin, "https://workorders.example");
  assert.equal(url.searchParams.get("reportShared"), id);
  assert.equal(url.searchParams.get("inventorySection"), "reports");
  assert.equal(url.searchParams.get("reportTab"), "reports");
  assert.equal(url.searchParams.has("returnTo"), false);
  assert.equal(sharedReportReturnTarget("?reportShared=not-a-report"), "");
});
