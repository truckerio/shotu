import { ServiceArrivalSettings } from "../../service-arrivals/ServiceArrivalSettings.jsx";
import {
  ArrowLeft,
  File02,
  Key01,
  MarkerPin01,
  Plus,
  Settings01,
  Tool02,
  Users01,
} from "@untitledui/icons";
import { PageHeader } from "../../../components/layout/PageHeader.jsx";
import { OperationalCollectionPage } from "../../../components/operations/OperationalCollectionPage.jsx";
import { OperationsWorkspace } from "../../../components/operations/OperationsWorkspace.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { CheckpointCollection } from "../../../components/ui/CheckpointCollection.jsx";
import { BackNavigation } from "../../../components/ui/BackNavigation.jsx";
import { isPlainPrimaryActivation } from "../../../components/ui/context-navigation.js";
import { useClientCheckpointPages } from "../../../components/ui/useClientCheckpointPages.js";
import { KioskSettingsPanel } from "../KioskSettingsPanel.jsx";
import { locationTaxesUrl } from "../taxes/location-tax-model.js";
import { locationHasTemplate } from "../adminLocationStatus.js";
import { TemplatePage, WorkorderRulesPage } from "./TemplatePage.jsx";
import { UsersPage } from "./UsersPage.jsx";

export function LocationsPage({ locations, loading, onCreate, onOpen }) {
  const queue = useClientCheckpointPages(locations, { pageSize: 15 });
  return (
    <OperationalCollectionPage
      className="admin-content admin-locations-content"
      surface
      title="Locations"
      actions={<Button variant="primary" icon={Plus} onClick={onCreate}>New location</Button>}
    >
      <CheckpointCollection
        ariaLabel="Locations"
        label="locations"
        pageSize={15}
        queue={{ ...queue, loading }}
        storageKey="admin-locations"
        renderItems={(entries) => <div className="admin-location-table">
          <div className="admin-table-head"><span>Location</span><span>Assigned active</span><span>Open work</span><span>Template</span><span></span></div>
          {loading ? <div className="admin-empty">Loading locations</div> : entries.map(({ item: location, key, rowProps }) => (
            <button {...rowProps} className="admin-location-row" type="button" key={key} onClick={() => onOpen(location.id)}>
              <span className="admin-location-name"><span className="admin-location-icon"><MarkerPin01 /></span><span><strong>{location.name}</strong><small>{location.address || location.type}</small></span></span>
              <span className="admin-location-stat"><small>Assigned active</small><strong>{location.assigned_active_user_count ?? location.user_count ?? 0}</strong></span>
              <span className="admin-location-stat"><small>Open work</small><strong>{location.open_workorder_count}</strong></span>
              <span className={`admin-location-stat ${locationHasTemplate(location) ? "admin-ready" : "admin-muted"}`}><small>Template</small><strong>{locationHasTemplate(location) ? "Ready" : "Missing"}</strong></span>
              <span className="admin-location-arrow" aria-hidden="true">›</span>
            </button>
          ))}
        </div>}
      />
    </OperationalCollectionPage>
  );
}

export function LocationDetailPage({
  actor,
  detail,
  draftQueue,
  tab,
  setTab,
  template,
  setTemplate,
  policy,
  setPolicy,
  onBack,
  onInvite,
  onManageUser,
  onResendInvite,
  resendingInviteId,
  onSaveTemplate,
  onSavePolicy,
  onOpenModules,
  saving,
  onOpenWorkorder,
}) {
  function handleBackToLocations(event) {
    if (!isPlainPrimaryActivation(event)) return;
    event.preventDefault();
    onBack();
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const origin = [...document.querySelectorAll(".admin-location-row")]
        .find((row) => row.querySelector(".admin-location-name strong")?.textContent?.trim() === detail.location.name);
      origin?.focus({ preventScroll: true });
    }));
  }

  return (
    <section className="admin-content">
      <PageHeader
        title={detail.location.name}
        subtitle={detail.location.address || detail.location.type}
        actions={actor?.role === "admin" ? <Button onClick={() => window.location.assign(locationTaxesUrl(detail.location.id))}>Tax settings</Button> : null}
        leading={<BackNavigation href="/?adminView=locations" onClick={handleBackToLocations}>Back to Locations</BackNavigation>}
      />
      <nav className="admin-tabs" aria-label="Location settings">
        <button className={tab === "work" ? "active" : ""} type="button" onClick={() => setTab("work")}><Tool02 /> Work</button>
        <button className={tab === "users" ? "active" : ""} type="button" onClick={() => setTab("users")}><Users01 /> Users</button>
        <button className={tab === "template" ? "active" : ""} type="button" onClick={() => setTab("template")}><File02 /> Template</button>
        <button className={tab === "rules" ? "active" : ""} type="button" onClick={() => setTab("rules")}><Settings01 /> Rules</button>
        <button className={tab === "kiosk" ? "active" : ""} type="button" onClick={() => setTab("kiosk")}><Key01 /> Kiosk</button>
      </nav>
      {tab === "work" ? <div className="operational-collection-surface admin-location-work"><OperationsWorkspace actor={actor} locations={[detail.location]} fixedLocationId={detail.location.id} {...draftQueue} onOpenWorkorder={onOpenWorkorder} /></div> : null}
      {tab === "users" ? <UsersPage actor={actor} detail={detail} onInvite={onInvite} onManage={onManageUser} onResend={onResendInvite} resendingId={resendingInviteId} /> : null}
      {tab === "template" ? <TemplatePage detail={detail} value={template} onChange={(key, value) => setTemplate((current) => ({ ...current, [key]: value }))} onSave={onSaveTemplate} saving={saving} /> : null}
      {tab === "rules" ? <><WorkorderRulesPage detail={detail} policy={policy} onChange={setPolicy} onOpenModules={onOpenModules} onSave={onSavePolicy} saving={saving} />{actor?.role === "admin" ? <div className="admin-panel admin-arrival-settings"><ServiceArrivalSettings key={detail.location.id} companyId={detail.location.company_id || detail.location.companyId} locations={[detail.location]} /></div> : null}</> : null}
      {tab === "kiosk" ? <KioskSettingsPanel locationId={detail.location.id} /> : null}
    </section>
  );
}
