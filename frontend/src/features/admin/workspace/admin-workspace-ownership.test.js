import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const controller = read("../AdminWorkspace.jsx");
const shell = read("./AdminWorkspaceShell.jsx");
const settings = read("./AdminSettingsWorkspace.jsx");
const locations = read("./LocationsPage.jsx");
const adminStyles = read("../admin.css");
const users = read("./UsersPage.jsx");
const template = read("./TemplatePage.jsx");
const operationsPage = read("./OperationsPage.jsx");
const operationsStyles = read("./operations-page.css");
const inventory = read("../../inventory/InventoryWorkspace.jsx");
const collectionPage = read("../../../components/operations/OperationalCollectionPage.jsx");

test("AdminWorkspace remains a controller with a stable public export", () => {
  assert.match(controller, /export function AdminWorkspace\(\{/);
  assert.ok(controller.replace(/\n$/, "").split("\n").length <= 480, "AdminWorkspace should stay at or below 480 lines");
  assert.match(controller, /<AdminWorkspaceShell/);
  assert.match(controller, /<AdminLocationDialogs/);
  assert.match(controller, /<AdminUserActionDialog/);
});

test("admin pages are owned outside the controller", () => {
  assert.doesNotMatch(controller, /OperationsWorkspace/);
  assert.doesNotMatch(controller, /IntegrationsSettings/);
  assert.doesNotMatch(controller, /KioskSettingsPanel/);
  assert.doesNotMatch(controller, /renderWorkorderPageHtml/);

  assert.match(shell, /<OperationsPage/);
  assert.doesNotMatch(shell, /SurveillanceWorkspace/);
  assert.doesNotMatch(shell, /Odoo entry/);
  assert.match(shell, /<AdminSettingsWorkspace/);
  assert.match(settings, /<IntegrationsSettings/);
  assert.match(settings, /<InspectionTemplatesPage/);
  assert.match(shell, /<LocationDetailPage/);
  assert.match(shell, /<LocationsPage/);
  assert.match(locations, /<UsersPage/);
  assert.match(locations, /<TemplatePage/);
  assert.match(locations, /<WorkorderRulesPage/);
  assert.match(locations, /<KioskSettingsPanel/);
});

test("Settings makes storage layout an Inventory configuration destination", () => {
  assert.match(settings, /tab === "templates" \|\| tab === "storage-layout"/);
  assert.match(settings, /title="Storage layout"/);
  assert.match(settings, /icon=\{Rows03\}/);
  assert.match(settings, /onManage=\{\(\) => changeTab\("storage-layout"\)\}/);
  assert.match(settings, /Back to Settings<\/BackNavigation>/);
  assert.match(settings, /<InventoryLocationsWorkspace/);
  assert.match(settings, /locations=\{locations\}/);
  assert.match(settings, /canApplyInventoryCount=\{actor\?\.role === "admin"\}/);
});

test("commercial profile has a Back to Settings link that returns to integrations", () => {
  assert.match(settings, /tab === "commercial"[\s\S]*?<BackNavigation/);
  assert.match(settings, /Back to Settings<\/BackNavigation>/);
  assert.match(settings, /isPlainPrimaryActivation\(event\)[\s\S]*?changeTab\("integrations"\)/);
});

test("Operations and Inventory share the operational collection page composition", () => {
  assert.match(operationsPage, /<OperationalCollectionPage/);
  assert.match(operationsPage, /title=\{product === "inspections" \? "Inspections" : "Workorders"\}/);
  assert.match(operationsPage, /actions=\{createAction\}[\s\S]*?surface/);
  assert.match(inventory, /<OperationalCollectionPage/);
  assert.match(inventory, /presentation=\{presentation\}/);
  assert.match(inventory, /<OperationalCollectionTabs/);
  assert.match(inventory, /<CheckpointCollection/);
  const checkpointCollection = readFileSync(new URL("../../../components/ui/CheckpointCollection.jsx", import.meta.url), "utf8");
  assert.match(checkpointCollection, /<OperationalCollectionTable/);
  assert.match(collectionPage, /headingLevel=\{embedded \? 2 : 1\}/);
  assert.match(shell, /activeSection=\{inventorySection\} onSectionChange=\{onInventorySectionChange\} onSectionTitleChange=\{onInventorySectionTitleChange\} showSectionNavigation=\{false\} showSectionNavigationOnPhone/);
  assert.match(shell, /view === "inventory"[\s\S]*?`inventory-\$\{inventorySection\}`/);
});

test("admin primary navigation keeps the shared 14px semibold hierarchy at standard desktop and touch sizes", () => {
  assert.match(adminStyles, /\.admin-primary-nav button\s*\{[^}]*font-size:\s*var\(--text-body\);[^}]*font-weight:\s*var\(--weight-semibold\);[^}]*min-height:\s*40px;/s);
  assert.match(adminStyles, /@media \(min-width: 641px\) and \(max-width: 1007px\)[\s\S]*?\.admin-primary-nav button\s*\{\s*min-height:\s*44px;/);
  assert.match(adminStyles, /@media \(max-width: 700px\)[\s\S]*?\.admin-mobile-nav button\s*\{[\s\S]*?min-height:\s*50px;/);
  assert.match(shell, /<nav className="admin-mobile-nav" aria-label="Admin workspace">/);
  assert.match(shell, /<ProfileMenu actor=\{actor\} mobileNav \/>/);
});

test("admin Operations keeps the authorized workorder queue mounted while inspections are active", () => {
  assert.match(operationsPage, /workorderAccess\.canRead \? <div hidden=\{product !== "workorders"\}>/);
  assert.match(operationsPage, /<OperationsWorkspace actor=\{actor\}/);
  assert.doesNotMatch(operationsPage, /:\s*<OperationsWorkspace/);
});

test("admin Operations title is the active product while shared navigation owns switching", () => {
  assert.match(operationsPage, /title=\{product === "inspections" \? "Inspections" : "Workorders"\}/);
  assert.match(operationsPage, /setCreatingInspection\(false\);/);
  assert.doesNotMatch(operationsPage, /ProductModeSwitch/);
  assert.doesNotMatch(operationsPage, /OperationsViewTitle|MenuTrigger|operations-page-title-trigger/);
  assert.match(operationsStyles, /@media \(max-width: 640px\)[\s\S]*\.admin-operations-content > \.page-header \{[\s\S]*grid-template-columns: minmax\(0, 1fr\) auto;/);
  assert.match(operationsStyles, /\.admin-operations-content > \.page-header \.page-header-actions \{[\s\S]*grid-column: 2;[\s\S]*width: auto;/);
});

test("admin Operations opens the inspection returned by create", () => {
  assert.match(operationsPage, /const \[createdInspectionId, setCreatedInspectionId\] = useState\(""\)/);
  assert.match(operationsPage, /onCreated=\{\(result\) => \{ setCreatingInspection\(false\); setCreatedInspectionId\(result\?\.inspection\?\.id \|\| ""\); \}\}/);
  assert.match(operationsPage, /initialInspectionId=\{createdInspectionId \|\| initialInspectionId\}/);
});

test("admin queue tabs and filters retain their height above scrolling results", () => {
  assert.match(operationsStyles, /\.operations-workspace > :is\(\.operational-collection-tabs-wrap, \.operations-toolbar, \.mobile-queue-toolbar\)\s*\{\s*flex: 0 0 auto;/);
  assert.match(operationsStyles, /\.admin-operations-content \.workorder-drafts-results,[\s\S]*?overflow: auto;/);
});

test("page owners retain their meaningful domain behavior", () => {
  assert.match(users, /locationUserGroups/);
  assert.match(users, /Pending invitations/);
  assert.match(users, /kiosk_pin_requires_change/);
  assert.match(template, /renderWorkorderPageHtml/);
  assert.match(template, /Mechanics can record parts used/);
  assert.match(locations, /assigned_active_user_count/);
  assert.match(locations, /fixedLocationId=\{detail\.location\.id\}/);
});

test("location detail has a Back to Locations link without changing location tabs", () => {
  assert.match(locations, /<BackNavigation/);
  assert.doesNotMatch(locations, /admin-location-detail-header/);
  assert.doesNotMatch(adminStyles, /admin-location-detail-header/);
  assert.match(locations, /Back to Locations<\/BackNavigation>/);
  assert.match(locations, /href="\/\?adminView=locations"/);
  assert.match(locations, /isPlainPrimaryActivation\(event\)/);
  assert.match(locations, /\.admin-location-row/);
  assert.match(locations, /focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(locations, /aria-label="Back to locations"/);
  assert.match(locations, /aria-label="Location settings"/);
});

test("Admin rail follows initial, requested and directly created operation products", () => {
  assert.match(operationsPage, /useState\(\(\) => requestedProduct \|\| \(initialInspectionId/);
  assert.match(operationsPage, /useEffect\(\(\) => \{\s*onProductChange\?\.\(product\);\s*\}, \[product, onProductChange\]\)/);
  assert.doesNotMatch(operationsPage, /onProductChange\?\.\(nextProduct\)/);
});
