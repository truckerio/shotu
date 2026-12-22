import { ServiceArrivalAlerts } from "../service-arrivals/ServiceArrivalAlerts.jsx";
import { WorkorderQueueFilter } from "../../components/workorders/WorkorderQueueFilter.jsx";
import { OperationsFilterPopover } from "../../components/operations/OperationsFilterPopover.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart03, Briefcase02, CheckCircle, CheckSquare, ClipboardCheck, Clock, File02, FileCheck02, Inbox01, Package, RefreshCw01, SearchMd, ShoppingCart01, Tool02, Truck01, Users01 } from "@untitledui/icons";
import { PageHeader } from "../../components/layout/PageHeader.jsx";
import { textEntryProps } from "../../components/forms/text-entry-policy.js";
import { WorkspaceCreateActions } from "../../components/layout/WorkspaceCreateActions.jsx";
import { RoleNavigationRail } from "../../components/layout/RoleNavigationRail.jsx";
import { WorkspaceHeader } from "../../components/layout/WorkspaceHeader.jsx";
import { ProfileMenu } from "../../components/account/ProfileMenu.jsx";
import { WorkorderQueueTabs, WorkorderRow, WorkorderTableHeader, workorderMatchesSearch } from "../../components/workorders/WorkorderQueue.jsx";
import { api } from "../../lib/api.js";
import { useAutomaticRefresh } from "../../hooks/useAutomaticRefresh.js";
import { useWorkorderPreferences } from "../../hooks/useWorkorderPreferences.js";
import { WorkorderDraftQueue } from "../workorder-drafts/index.js";
import { MobileQueueToolbar } from "../../components/operations/MobileQueueToolbar.jsx";
import { PartRequestQueue } from "../../components/operations/PartRequestQueue.jsx";
import { usePartRequestQueueCount } from "../../components/operations/usePartRequestQueueCount.js";
import { ProgressiveQueue } from "../../components/responsive/ProgressiveQueue.jsx";
import { progressiveQueueResetKey } from "../../components/responsive/ProgressiveQueue.js";
import { InventoryWorkspace } from "../inventory/InventoryWorkspace.jsx";
import { UnitsWorkspace } from "../units/UnitsWorkspace.jsx";
import { CustomersWorkspace } from "../customers/CustomersWorkspace.jsx";
import { CreateInspectionPage, InspectionExperience } from "../inspections/index.js";
import { inspectionQueueRequested, inspectionReturnContext } from "../../app/routes/route-state.js";
import {
  OFFICE_PRIMARY_TABS,
  serviceArrivalCompanies,
  OFFICE_SECONDARY_TAB_KEYS,
  needsOfficeAction,
  officeAttentionReasons,
  officeHandoffSummary,
  officeLifecycle,
  officeQueueFilterState,
  officeQueueForViewport,
  officeRowsForTab,
  officeTabForMechanicFilter,
  officeUrgency,
} from "./officeWorkspaceConfig.js";
import "./office.css";
import "../role-workspaces.css";

function uniqueRows(...groups) {
  const rows = groups.flat().filter(Boolean);
  const seen = new Set();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

function requestedOfficeWorkspace(search = "") {
  const params = new URLSearchParams(search);
  const requested = params.get("view");
  if (!requested && params.get("adminView") === "operations") return "needs";
  if (requested === "invoices") return "inventory";
  return ["customers", "drafts", "inventory", "units"].includes(requested) ? requested : "";
}

function requestedInventoryPageTitle(search = "") {
  const params = new URLSearchParams(search);
  if (params.get("view") === "invoices" || params.has("invoiceRun") || params.get("inventoryAction") === "upload-invoice") return "Invoice intake";
  if (params.has("countImport") || params.get("inventoryAction") === "count") return "Starting inventory";
  const section = params.get("inventorySection") || "stock";
  return { stock: "Stock", inbound: "Purchasing", purchases: "Purchasing", tasks: "Tasks", reports: "Reports" }[section] || "Stock";
}

function requestedInventorySection(search = "") {
  const requested = new URLSearchParams(search).get("inventorySection");
  if (requested === "inbound") return "purchases";
  return ["stock", "purchases", "tasks", "reports"].includes(requested) ? requested : "stock";
}

const INVENTORY_ROUTE_PARAMS = ["inventorySection", "invoiceRun", "inventoryAction", "countImport", "purchaseOrderId", "purchaseOrderNumber", "taskOwner", "taskId", "taskLocation", "reuseCaseId", "positionId", "receiptId", "deliveryId", "approvalId", "stockMode", "stockAction", "queueTaskType", "queueTaskId", "queueTaskLocation"];

function buildOfficeRows(dashboard) {
  if (!dashboard) return [];
  return uniqueRows(dashboard.open, dashboard.active, dashboard.parts, dashboard.done, dashboard.closed);
}

function rowMechanicNames(row) {
  const names = row.mechanics?.map((mechanic) => mechanic.name).filter(Boolean) || [];
  if (names.length) return names;
  return row.mechanicName ? [row.mechanicName] : ["Unassigned"];
}

function mechanicStats(rows, roster = []) {
  const stats = new Map();
  for (const mechanic of roster) {
    stats.set(mechanic.id || mechanic.name, {
      id: mechanic.id,
      name: mechanic.name,
      total: 0,
      active: 0,
      attention: 0,
      done: 0,
    });
  }
  for (const row of rows) {
    const assigned = row.mechanics?.length
      ? row.mechanics
      : row.mechanicName ? [{ id: row.mechanicId, name: row.mechanicName }] : [];
    for (const mechanic of assigned) {
      const key = mechanic.id || mechanic.name;
      const current = stats.get(key) || {
        id: mechanic.id,
        name: mechanic.name,
        total: 0,
        active: 0,
        attention: 0,
        done: 0,
      };
      current.total += 1;
      if (["accepted", "in_progress"].includes(officeLifecycle(row))) current.active += 1;
      if (officeAttentionReasons(row).length) current.attention += 1;
      if (["mechanic_done", "closed", "odoo_entered"].includes(officeLifecycle(row))) current.done += 1;
      stats.set(key, current);
    }
  }
  return [...stats.values()].sort((a, b) => b.attention - a.attention || b.active - a.active || a.name.localeCompare(b.name));
}

export function OfficeWorkspace({
  actor,
  drafts = [],
  draftLoading = false,
  draftError = "",
  draftBusyId = "",
  onCreateWorkorder,
  onOpenDraft,
  onDiscardDraft,
  onTakeoverDraft,
  onRefreshDrafts,
  onOpenWorkorder,
  inspectionAccess = { canRead: false, canWrite: false },
  workorderAccess = { canRead: true, canWrite: true },
}) {
  const [dashboard, setDashboard] = useState(null);
  const [activeTab, setActiveTab] = useState(() => requestedOfficeWorkspace(window.location.search) || "needs");
  const [search, setSearch] = useState("");
  const [lifecycleFilter, setLifecycleFilter] = useState("");
  const [mechanicFilter, setMechanicFilter] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [partFilters, setPartFilters] = useState({
    locationId: "",
    search: "",
    status: "",
    supply: "",
    sort: "waiting:desc",
  });
  const [partRequestRefreshKey, setPartRequestRefreshKey] = useState(0);
  const [inventorySection, setInventorySection] = useState(() => requestedInventorySection(window.location.search));
  const [inventoryWorkspaceResetKey, setInventoryWorkspaceResetKey] = useState(0);
  const [inventoryPageTitle, setInventoryPageTitle] = useState(() => requestedInventoryPageTitle(window.location.search));
  const [inventoryHeaderActions, setInventoryHeaderActions] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const inspectionReturn = inspectionReturnContext();
  const initialInspectionId = inspectionAccess.canRead ? inspectionReturn?.inspectionId || "" : "";
  const [product, setProduct] = useState(() => initialInspectionId || (inspectionAccess.canRead && inspectionQueueRequested()) || (!workorderAccess.canRead && inspectionAccess.canRead) ? "inspections" : "workorders");
  const [creatingInspection, setCreatingInspection] = useState(false);
  const [createdInspectionId, setCreatedInspectionId] = useState("");
  const preferenceHydrated = useRef(false);
  const lastOperationsTab = useRef("needs");
  const requestedWorkspace = useMemo(() => requestedOfficeWorkspace(window.location.search), []);
  const queuePreferences = useWorkorderPreferences("office");
  const partRequestCount = usePartRequestQueueCount({ refreshKey: partRequestRefreshKey, enabled: workorderAccess.canRead });

  async function loadDashboard() {
    setError("");
    const result = await api("/api/office/dashboard");
    setDashboard(result);
    setLoading(false);
  }

  useEffect(() => {
    if (!workorderAccess.canRead) { setLoading(false); return; }
    loadDashboard().catch((err) => {
      setError(err.message);
      setLoading(false);
    });
  }, [workorderAccess.canRead]);
  useAutomaticRefresh(
    () => {
      setPartRequestRefreshKey((current) => current + 1);
      return loadDashboard().catch((err) => setError(err.message));
    },
    { enabled: workorderAccess.canRead },
  );

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("view") === "invoices") {
      url.searchParams.set("view", "inventory");
      window.history.replaceState({}, "", url);
    }
  }, []);

  useEffect(() => {
    if (!queuePreferences.ready || preferenceHydrated.current) return;
    const saved = queuePreferences.filters;
    const savedActiveTab = saved.activeTab === "invoices" ? "inventory" : saved.activeTab;
    const savedTabCandidate = !requestedWorkspace && ["needs", "open", "active", "parts", "done", "doneOdoo", "customers", "drafts", "inventory", "units", "all", "closed"].includes(savedActiveTab)
      ? savedActiveTab
      : requestedWorkspace || "needs";
    const savedTab = officeQueueForViewport(
      savedTabCandidate,
      window.matchMedia("(max-width: 700px)").matches,
    );
    const normalized = officeQueueFilterState(savedTab, saved);
    setActiveTab(normalized.activeTab);
    setLifecycleFilter(normalized.lifecycleFilter);
    setMechanicFilter(normalized.mechanicFilter);
    setLocationFilter(saved.locationFilter || "");
    preferenceHydrated.current = true;
  }, [requestedWorkspace, queuePreferences.ready]);

  useEffect(() => {
    const phoneQuery = window.matchMedia("(max-width: 700px)");
    function normalizeDesktopQueue(event) {
      if (!event.matches) {
        setActiveTab((current) => officeQueueForViewport(current, false));
      }
    }
    phoneQuery.addEventListener("change", normalizeDesktopQueue);
    return () => phoneQuery.removeEventListener("change", normalizeDesktopQueue);
  }, []);

  useEffect(() => {
    if (!preferenceHydrated.current) return;
    queuePreferences.save(
      { activeTab, lifecycleFilter, mechanicFilter, locationFilter },
      { defaultView: activeTab },
    );
  }, [activeTab, lifecycleFilter, mechanicFilter, locationFilter]);

  async function openDetail(id, options) {
    setError("");
    try {
      await onOpenWorkorder(id, options);
    } catch (err) {
      setError(err.message);
    }
  }

  function selectQueue(nextTab) {
    const normalized = officeQueueFilterState(nextTab, { lifecycleFilter, mechanicFilter });
    setActiveTab(normalized.activeTab);
    setLifecycleFilter(normalized.lifecycleFilter);
    setMechanicFilter(normalized.mechanicFilter);
  }

  function selectWorkspace(nextWorkspace) {
    if (nextWorkspace === "operations") {
      replaceOfficeWorkspaceRoute();
      setActiveTab(lastOperationsTab.current);
      return;
    }
    if (nextWorkspace === "customers") replaceOfficeWorkspaceRoute("customers");
    if (nextWorkspace === "units") replaceOfficeWorkspaceRoute("units");
    setProduct("workorders");
    setActiveTab(nextWorkspace);
  }

  function replaceOfficeWorkspaceRoute(view = "") {
    const url = new URL(window.location.href);
    if (view) url.searchParams.set("view", view);
    else url.searchParams.delete("view");
    for (const key of INVENTORY_ROUTE_PARAMS) url.searchParams.delete(key);
    window.history.replaceState({}, "", url);
  }

  function selectOperationsProduct(nextProduct) {
    selectWorkspace("operations");
    setProduct(nextProduct);
    setCreatingInspection(false);
    setCreatedInspectionId("");
  }

  function selectInventorySection(nextSection) {
    setProduct("workorders");
    setActiveTab("inventory");
    setInventorySection(nextSection);
    const url = new URL(window.location.href);
    url.searchParams.set("view", "inventory");
    for (const key of INVENTORY_ROUTE_PARAMS) url.searchParams.delete(key);
    url.searchParams.set("inventorySection", nextSection);
    window.history.replaceState({}, "", url);
    setInventoryWorkspaceResetKey((current) => current + 1);
  }

  function syncInventorySection(nextSection) {
    setInventorySection(nextSection);
  }

  function selectMechanic(nextMechanic) {
    setMechanicFilter(nextMechanic);
    setActiveTab((current) => officeTabForMechanicFilter(current, nextMechanic));
  }

  function clearOfficeFilters() {
    setSearch("");
    setMechanicFilter("");
    setLocationFilter("");
    setLifecycleFilter("");
  }

  function updatePartFilter(key, value) {
    setPartFilters((current) => ({ ...current, [key]: value }));
  }

  const allRows = useMemo(() => buildOfficeRows(dashboard), [dashboard]);
  const needsRows = useMemo(() => allRows.filter(needsOfficeAction), [allRows]);
  const mechanics = useMemo(() => mechanicStats(allRows, dashboard?.mechanics), [allRows, dashboard?.mechanics]);
  const locations = useMemo(() => [...new Set(allRows.map((row) => row.locationName).filter(Boolean))].sort(), [allRows]);
  const partLocations = useMemo(() => {
    const byId = new Map();
    for (const row of allRows) {
      if (row.locationId && row.locationName) byId.set(row.locationId, { id: row.locationId, name: row.locationName });
    }
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  }, [allRows]);
  const doneOdooRows = useMemo(
    () => officeRowsForTab("doneOdoo", dashboard, allRows, needsRows),
    [allRows, dashboard, needsRows],
  );
  const tabs = [
    { key: "needs", label: "Needs action", count: needsRows.length, icon: Tool02 },
    { key: "open", label: "Unassigned", count: dashboard?.open?.length || 0, icon: Inbox01 },
    { key: "active", label: "Active", count: dashboard?.active?.length || 0, icon: Clock },
    { key: "parts", label: "Parts", count: partRequestCount.loaded ? partRequestCount.total : null, icon: Tool02 },
    { key: "done", label: "Ready review", count: dashboard?.done?.length || 0, icon: CheckCircle },
    { key: "customers", label: "Customers", count: null, icon: Briefcase02 },
    { key: "drafts", label: "Drafts", count: drafts.length, icon: File02 },
    { key: "inventory", label: "Inventory", count: null, icon: Package },
    { key: "units", label: "Units", count: null, icon: Tool02 },
    { key: "all", label: "All", count: allRows.length, icon: Briefcase02 },
    { key: "closed", label: "Closed", count: dashboard?.closed?.length || 0, icon: FileCheck02 },
  ];
  const desktopQueueTabs = tabs.filter((tab) => !["customers", "inventory", "units"].includes(tab.key));
  const mobilePrimaryTabs = OFFICE_PRIMARY_TABS.map((tab) => ({
    ...tab,
    count: tab.key === "needs"
      ? needsRows.length
      : tab.key === "active"
        ? dashboard?.active?.length || 0
        : doneOdooRows.length,
  }));
  const mobileSecondaryTabs = tabs.filter((tab) => OFFICE_SECONDARY_TAB_KEYS.includes(tab.key));
  const tabRows = ["customers", "inventory", "units"].includes(activeTab) ? [] : officeRowsForTab(activeTab, dashboard, allRows, needsRows);
  const filteredRows = tabRows
    .filter((row) => !lifecycleFilter || officeLifecycle(row) === lifecycleFilter)
    .filter((row) => !mechanicFilter || rowMechanicNames(row).includes(mechanicFilter))
    .filter((row) => !locationFilter || row.locationName === locationFilter)
    .filter((row) => workorderMatchesSearch(row, search))
    .sort((left, right) => officeUrgency(left) - officeUrgency(right) || new Date(left.updatedAt || left.createdAt) - new Date(right.updatedAt || right.createdAt));

  useEffect(() => {
    if (!["customers", "inventory", "units"].includes(activeTab)) lastOperationsTab.current = activeTab;
  }, [activeTab]);

  const officePhoneOperationsNavigation = (
    <nav className="office-phone-operations-nav" aria-label="Office operations sections">
      {workorderAccess.canRead ? <button className={product === "workorders" && activeTab !== "customers" ? "active" : ""} type="button" aria-current={product === "workorders" && activeTab !== "customers" ? "page" : undefined} onClick={() => selectOperationsProduct("workorders")}>Workorders</button> : null}
      {workorderAccess.canRead ? <button className={activeTab === "customers" ? "active" : ""} type="button" aria-current={activeTab === "customers" ? "page" : undefined} onClick={() => selectWorkspace("customers")}>Customers</button> : null}
      {inspectionAccess.canRead ? <button className={product === "inspections" ? "active" : ""} type="button" aria-current={product === "inspections" ? "page" : undefined} onClick={() => selectOperationsProduct("inspections")}>Inspections</button> : null}
    </nav>
  );
  const officeMobileNavigation = (
    <nav className="office-mobile-nav" aria-label="Office workspace" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(44px, 1fr))" }}>
      <button className={!['inventory', 'units'].includes(activeTab) ? "active" : ""} type="button" onClick={() => selectWorkspace("operations")}><Briefcase02 /><span>Operations</span></button>
      <button className={activeTab === "inventory" ? "active" : ""} type="button" onClick={() => selectWorkspace("inventory")}><Package /><span>Inventory</span></button>
      <button className={activeTab === "units" ? "active" : ""} type="button" onClick={() => selectWorkspace("units")}><Truck01 /><span>Units</span></button>
      <ProfileMenu actor={actor} mobileNav />
    </nav>
  );
  const isOperationsWorkspace = !["inventory", "units"].includes(activeTab);
  const officeRail = (
    <RoleNavigationRail actor={actor} ariaLabel="Office workspace" activeId={activeTab === "customers" ? "customers" : activeTab === "inventory" ? `inventory-${inventorySection}` : activeTab === "units" ? "units" : product}
      groups={[
        { id: "operations", label: "Operations", items: [{ id: "workorders", label: "Workorders", icon: Briefcase02, visible: workorderAccess.canRead }, { id: "customers", label: "Customers", icon: Users01, visible: workorderAccess.canRead }, { id: "inspections", label: "Inspections", icon: ClipboardCheck, visible: inspectionAccess.canRead }] },
        { id: "inventory", label: "Inventory", items: [{ id: "inventory-stock", label: "Stock", icon: Package }, { id: "inventory-purchases", label: "Purchasing", icon: ShoppingCart01 }, { id: "inventory-tasks", label: "Tasks", icon: CheckSquare }, { id: "inventory-reports", label: "Reports", icon: BarChart03 }] },
      ]}
      items={[{ id: "units", label: "Units", icon: Truck01 }]}
      onNavigate={(id) => id === "workorders" || id === "inspections" ? selectOperationsProduct(id) : id === "customers" ? selectWorkspace("customers") : id === "units" ? selectWorkspace("units") : selectInventorySection(id.replace("inventory-", ""))}
    />
  );
  const pageTitle = activeTab === "customers" ? "Customers" : activeTab === "inventory" ? inventoryPageTitle : activeTab === "units" ? "Units" : product === "inspections" ? "Inspections" : "Workorders";

  if (product === "inspections" && inspectionAccess.canRead) {
    return (
      <main className="prototype mechanic-home office-home workspace-operations inspection-workspace is-operations-workspace">
        <WorkspaceHeader actor={actor} className="office-phone-account-header" />
        <div className="office-shell">
          {officeRail}
          <div className="office-main-content">
            <PageHeader className="office-operations-page-header" title={pageTitle} actions={<WorkspaceCreateActions actor={actor} onCreateWorkorder={workorderAccess.canWrite ? onCreateWorkorder : null} onCreateInspection={inspectionAccess.canWrite ? () => setCreatingInspection(true) : null} />} />
            {officePhoneOperationsNavigation}
            <section className="operational-collection-surface office-inspection-work-surface">
            {creatingInspection
              ? <CreateInspectionPage actor={actor} access={{ canCreate: inspectionAccess.canWrite }} request={api} onCreated={(result) => { setCreatingInspection(false); setCreatedInspectionId(result?.inspection?.id || ""); }} onCancel={() => setCreatingInspection(false)} />
              : <InspectionExperience actor={actor} projection={inspectionAccess.canWrite ? "office" : "read_only"} initialInspectionId={createdInspectionId || initialInspectionId} onCreateWorkorder={workorderAccess.canWrite ? onCreateWorkorder : null} onOpenWorkorder={workorderAccess.canRead ? openDetail : null} />}
            </section>
          </div>
        </div>
        {officeMobileNavigation}
      </main>
    );
  }

  return (
    <main className={`prototype mechanic-home office-home workspace-operations is-${activeTab === "inventory" ? "inventory" : activeTab === "units" ? "units" : "operations"}-workspace`}>
      <WorkspaceHeader actor={actor} className="office-phone-account-header" />
      <div className="office-shell">
      {officeRail}
      <div className="office-main-content">
      <PageHeader
        className={["inventory", "units"].includes(activeTab) ? "office-collection-page-header" : "office-operations-page-header"}
        title={pageTitle}
        actions={isOperationsWorkspace ? <WorkspaceCreateActions actor={actor} onCreateWorkorder={workorderAccess.canWrite ? onCreateWorkorder : null} onCreateInspection={inspectionAccess.canWrite ? () => { setProduct("inspections"); setCreatingInspection(true); } : null} /> : activeTab === "inventory" ? inventoryHeaderActions : null}
      />
      {isOperationsWorkspace ? officePhoneOperationsNavigation : null}
      {isOperationsWorkspace ? serviceArrivalCompanies(actor).map(company => <ServiceArrivalAlerts key={company.companyId} companyId={company.companyId} onReview={alert => { if (alert.sourceWorkorderId) window.location.assign(`/?${new URLSearchParams({ workorder: alert.sourceWorkorderId, section: "service" })}`); }} />) : null}
      <section className={`office-layout${["customers", "drafts", "inventory", "units", "parts"].includes(activeTab) ? " is-drafts" : ""}${isOperationsWorkspace ? " operational-collection-surface office-primary-work-surface" : ""}`}>
        <section className={`mechanic-queue-shell office-table-shell${["inventory", "units"].includes(activeTab) ? " is-frameless-collection" : ""}`}>
          {isOperationsWorkspace && activeTab !== "customers" ? <div className="queue-toolbar office-toolbar role-queue-toolbar">
            <MobileQueueToolbar
              className="role-mobile-primary-queues"
              tabs={mobilePrimaryTabs}
              activeTab={activeTab}
              onChange={selectQueue}
              label="Open office queues, search, and filters"
              title="Queues, search, and filters"
              filtersActive={Boolean(search || mechanicFilter || locationFilter || lifecycleFilter)}
              onClearFilters={clearOfficeFilters}
            >
              <div className="role-mobile-secondary-queues">
                <WorkorderQueueTabs tabs={mobileSecondaryTabs} activeTab={activeTab} onChange={selectQueue} />
              </div>
              {!["drafts", "inventory", "units", "parts"].includes(activeTab) ? <>
                <label className="mechanic-search">
                  <SearchMd />
                  <input {...textEntryProps("search")} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search unit, workorder, location, or mechanic" aria-label="Search office workorders" />
                </label>
                <label><span>Mechanic</span><Dropdown value={mechanicFilter} onChange={(event) => selectMechanic(event.target.value)}><option value="">All mechanics</option>{mechanics.map((mechanic) => <option key={mechanic.id || mechanic.name} value={mechanic.name}>{mechanic.name}</option>)}</Dropdown></label>
                {locations.length > 1 ? <label><span>Location</span><Dropdown value={locationFilter} onChange={(event) => setLocationFilter(event.target.value)}><option value="">All locations</option>{locations.map((location) => <option key={location} value={location}>{location}</option>)}</Dropdown></label> : null}
                <label><span>Stage</span><Dropdown value={lifecycleFilter} onChange={(event) => setLifecycleFilter(event.target.value)}><option value="">All stages</option><option value="open">Unassigned</option><option value="accepted">Accepted</option><option value="in_progress">In progress</option><option value="mechanic_done">Ready for review</option><option value="closed">Closed</option><option value="odoo_entered">Odoo entered</option><option value="cancelled">Cancelled</option></Dropdown></label>
              </> : null}
            </MobileQueueToolbar>
            <div className="office-filter-row operations-filter-row role-desktop-filters">
              <div className="office-queue-field"><WorkorderQueueFilter options={desktopQueueTabs} value={activeTab} onChange={selectQueue} /></div>
              {!["drafts", "inventory", "units", "parts"].includes(activeTab) ? <>
                  <label className="mechanic-search">
                    <SearchMd />
                    <input {...textEntryProps("search")} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search unit, workorder, location, or mechanic" aria-label="Search office workorders" />
                  </label>
                  {locations.length > 1 ? (
                    <Dropdown className="office-inline-filter" value={locationFilter} onChange={(event) => setLocationFilter(event.target.value)} aria-label="Location filter">
                      <option value="">All locations</option>
                      {locations.map((location) => <option key={location} value={location}>{location}</option>)}
                    </Dropdown>
                  ) : null}
                  <Dropdown className="office-inline-filter" value={lifecycleFilter} onChange={(event) => setLifecycleFilter(event.target.value)} aria-label="Lifecycle filter">
                    <option value="">All stages</option>
                    <option value="open">Unassigned</option>
                    <option value="accepted">Accepted</option>
                    <option value="in_progress">In progress</option>
                    <option value="mechanic_done">Ready for review</option>
                    <option value="closed">Closed</option>
                    <option value="odoo_entered">Odoo entered</option>
                    <option value="cancelled">Cancelled</option>
                  </Dropdown>
              </> : null}
            </div>
          </div> : null}

          {activeTab === "customers" ? (
            <CustomersWorkspace actor={actor} />
          ) : activeTab === "units" ? (
            <UnitsWorkspace actorId={actor?.id} presentation="embedded" />
          ) : activeTab === "inventory" ? (
            <InventoryWorkspace key={inventoryWorkspaceResetKey} actorId={actor?.id} canApplyInventoryCount={false} presentation="embedded" activeSection={inventorySection} onSectionChange={syncInventorySection} onSectionTitleChange={setInventoryPageTitle} onSectionActionsChange={setInventoryHeaderActions} showSectionNavigation={false} showSectionNavigationOnPhone />
          ) : activeTab === "drafts" ? (
            <WorkorderDraftQueue
              role={actor.role}
              actorId={actor.id}
              drafts={drafts}
              loading={draftLoading}
              error={draftError}
              busyId={draftBusyId}
              onOpen={onOpenDraft}
              onDiscard={onDiscardDraft}
              onTakeover={onTakeoverDraft}
              onRefresh={onRefreshDrafts}
            />
          ) : activeTab === "parts" ? (
            <PartRequestQueue
              filters={partFilters}
              locations={partLocations}
              onFiltersChange={updatePartFilter}
              onOpenWorkorder={openDetail}
              refreshKey={partRequestRefreshKey}
            />
          ) : (
            <>
              {error ? <p className="ops-error" role="alert">{error}</p> : null}
              <WorkorderTableHeader variant="office" mechanicFilter={<OperationsFilterPopover column label="Mechanics" active={Boolean(mechanicFilter)}>
                <label><span>Mechanic</span><Dropdown aria-label="Mechanic filter" value={mechanicFilter} onChange={(event) => selectMechanic(event.target.value)}><option value="">All mechanics</option>{mechanics.map((mechanic) => <option key={mechanic.id || mechanic.name} value={mechanic.name}>{mechanic.name}</option>)}</Dropdown></label>
              </OperationsFilterPopover>} />
              <div className="mechanic-work-list" aria-live="polite">
                {loading ? (
                  <div className="mechanic-empty-state"><RefreshCw01 className="loading-icon" /><strong>Loading workorders</strong></div>
                ) : filteredRows.length ? (
                  <ProgressiveQueue
                    items={filteredRows}
                    resetKey={progressiveQueueResetKey([
                      activeTab,
                      search,
                      lifecycleFilter,
                      mechanicFilter,
                      locationFilter,
                    ])}
                    renderItem={(workorder) => {
                      const handoff = activeTab === "needs" ? officeHandoffSummary(workorder) : null;
                      return (
                        <div className={`office-queue-task${handoff ? " has-handoff" : ""}`}>
                          {handoff ? (
                            <div className={`office-handoff-callout is-${handoff.reason}`}>
                              <strong>{handoff.label}</strong>
                              {handoff.note ? <span>{handoff.note}</span> : null}
                            </div>
                          ) : null}
                          <WorkorderRow workorder={workorder} variant="office" onOpen={() => openDetail(workorder.id)} />
                        </div>
                      );
                    }}
                  />
                ) : (
                  <div className="mechanic-empty-state">
                    <strong>No matching workorders</strong>
                    {search || mechanicFilter || locationFilter || lifecycleFilter ? (
                      <>
                        <span>Current filters hide this queue.</span>
                        <button type="button" onClick={clearOfficeFilters}>Clear filters</button>
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </section>
      </div>
      </div>
      {officeMobileNavigation}
    </main>
  );
}
