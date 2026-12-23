import { InspectionMaintenancePanel } from "../inspections/InspectionMaintenancePanel.jsx";
import { VehicleServicePlans } from "../service-plans/VehicleServicePlans.jsx";
import { cloneElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle, Save01, XClose } from "@untitledui/icons";
import { OperationalCheckboxGroup } from "../../components/forms/OperationalCheckboxGroup.jsx";
import { Button } from "../../components/ui/Button.jsx";
import { PreviewToggle } from "../../components/preview/PreviewPane.jsx";
import { ChatComposer } from "../../components/workorders/ChatComposer.jsx";
import { localizedMechanicHelpActions } from "../../components/workorders/mechanic-help-prompts.js";
import { ChatThread } from "../../components/workorders/ChatThread.jsx";
import { WorkorderToolsPanel } from "../../components/workorders/WorkorderToolsPanel.jsx";
import { WorkorderDetailSurface } from "../../components/workorders/WorkorderDetailSurface.jsx";
import { WorkDoneButton } from "../../components/workorders/WorkDoneButton.jsx";
import { WorkDoneConfirmationDialog } from "../../components/workorders/WorkDoneConfirmationDialog.jsx";
import { ApproveButton } from "../../components/workorders/ApproveButton.jsx";
import { useChatReceipts } from "../../components/workorders/chat/useChatReceipts.js";
import { useVisualViewport } from "../../hooks/useVisualViewport.js";
import { formatUiDateRange } from "../../lib/workorder-presentation.js";
import { BrowserPrintDocument, Field, PrintModal } from "../generator/GeneratorUi.jsx";
import { WorkorderDetailSections } from "./WorkorderDetailSections.jsx";
import { mainWorkorderSections, requestedWorkorderTool } from "./workorder-tools-model.js";
import { NarrativeField } from "../../components/forms/NarrativeField.jsx";
import { interfaceText, localizedUnitType } from "../../i18n/index.js";
import { resolveWorkPerformed } from "../../../../shared/workorder-completion.js";
import { MechanicProgressStatus } from "../mechanic/progress/MechanicProgressStatus.jsx";
import {
  buildCompactPhoneDetailSections,
  coerceAllowedDetailSection,
  workorderNeedsChatAttention,
} from "./workorder-detail-sections.js";
import { RETURN_CATEGORIES } from "./workorder-handoff.js";
import { useWorkorderOdooModule } from "../workorder-modules/odoo/useWorkorderOdooModule.js";
import { isWorkorderOdooEligible } from "../workorder-modules/odoo/workorder-odoo-model.js";
import { useUnitServiceHistory } from "../workorder-modules/unit/useUnitServiceHistory.js";
import { WorkorderCustomerDocumentsPanel } from "../customer-documents/WorkorderCustomerDocumentsPanel.jsx";
import { WorkorderChatWorkspace } from "../customer-documents/WorkorderChatWorkspace.jsx";
import { useWorkorderCustomerDocuments } from "../customer-documents/useWorkorderCustomerDocuments.js";
import { CustomerDocumentDiscountEditor } from "../customer-documents/CustomerDocumentDiscountEditor.jsx";
import { detailFinancialSourceDirty } from "../customer-documents/detail-financial-state.js";
import { isPlainPrimaryActivation } from "../../components/ui/context-navigation.js";
import { inspectionReturnContext, inspectionWorkspaceSearch, workspaceSearchForRole } from "../../app/routes/route-state.js";
import {
  resolveWorkorderModulePolicy,
  WORKORDER_MODULE_IDS,
  WORKORDER_SURFACES,
} from "../workorder-modules/workorder-module-registry.js";
import { WorkorderActivityStatus } from "./WorkorderActivityStatus.jsx";
import { LaborDateDialog } from "./LaborDateDialog.jsx";
import { useWorkorderWorkLog } from "./useWorkorderWorkLog.js";
import "./workorder-work-log.css";

function MechanicActionMessage({ action, validationActive = false }) {
  if (!action?.message || (action.validationField && !validationActive)) return null;
  const validation = Boolean(action.validationField);
  return (
    <p
      className={`mechanic-action-message ${validation ? "is-validation-warning" : ""}`.trim()}
      role={validation ? "alert" : "status"}
    >
      {validation ? <strong>{action.message}</strong> : action.message}
    </p>
  );
}

function detailParent(actorRole, isOfficeDetail, locale) {
  const url = new URL(window.location.href);
  const inspectionReturn = inspectionReturnContext(url.searchParams);
  url.search = workspaceSearchForRole(actorRole, { inspectionReturn });
  return {
    label: inspectionReturn ? "Inspection" : actorRole === "admin" ? "Operations" : isOfficeDetail ? "Office" : interfaceText(locale, "mechanic.myWork"),
    href: url.toString(),
  };
}

function InspectionSourceReferences({ detailStatus, inspectionContext, inspectionContextUnavailable, actorRole }) {
  if (detailStatus !== "closed") return null;
  const sources = inspectionContext?.sources || [];
  if (!sources.length) return inspectionContextUnavailable ? <p className="workorder-inspection-context-unavailable" role="status">Inspection history is unavailable.</p> : null;
  const exactOne = sources.length === 1;
  const multiple = !exactOne;
  return <section className="workorder-inspection-sources" aria-label="Source inspections">
    <strong>{multiple ? "Choose source inspection" : "Source inspection"}</strong>
    {sources.map((source) => <div key={source.inspectionId}>
      <span>{source.inspectionNumber || "Inspection"}</span>
      <a href={inspectionWorkspaceSearch(actorRole, source.inspectionId)}>View inspection</a>
      {source.eligible ? <a href={inspectionWorkspaceSearch(actorRole, source.inspectionId, "reinspect")}>Reinspect</a> : source.blockerMessage ? <small>{source.blockerMessage}</small> : <small>Reinspection is not available.</small>}
    </div>)}
  </section>;
}

export function WorkorderDetailPage({
  activeWorkorder,
  actor,
  assignedMechanicIds,
  browserPrintPayload,
  canPrint,
  conversationMessages,
  currentStatusLabel,
  detailMechanicNames,
  detailLocationName,
  detailSection,
  detailSections,
  detailStatus,
  filledPartCount,
  form,
  formRef,
  isCompact,
  isMechanicDetail,
  isOfficeDetail,
  isPhone,
  locale = "en",
  mapsConfig,
  mechanicAction,
  mechanicAsset,
  mechanicFinish,
  mechanicMapLocation,
  mechanicMapVehicle,
  mechanicProgress,
  mechanicUnitType,
  mechanicVehicleLabel,
  officeAssignment,
  officeAssignmentChanged,
  officeCloseNote,
  officeCloseOpen,
  officeReturn,
  officeCancel,
  officeDetailState,
  officeLocations,
  pendingPartCount,
  policyOverrides,
  printState,
  primaryActionLabel,
  request,
  range,
  selectedVehicle,
  showEmbeddedPreview,
  vehicleLookup,
  visibleTimeline,
  applyVehicle,
  acceptOpenedMechanicWorkorder,
  closeOfficeWorkorder,
  markOfficeWorkorderDone,
  cancelOfficeWorkorder,
  printWorkorders,
  printRevisedCopy,
  openOfficeCancel,
  openOfficeReturn,
  reloadActiveWorkorder,
  returnToRoleWorkspace,
  saveActiveUsedParts,
  saveOfficeWorkorder,
  selectDetailSection,
  selectOfficeLocation,
  sendWorkorderChat,
  setDetailSection,
  setMechanicFinish,
  setOfficeAssignment,
  setOfficeCloseNote,
  setOfficeCloseOpen,
  setOfficeReturn,
  setOfficeCancel,
  setOfficeDetailState,
  setPrintState,
  submitMechanicFinish,
  returnOfficeWorkorder,
  toggleWorkorderTools,
  updateActiveUsedParts,
  updateActiveLaborHours,
  updateField,
  updateOfficeMechanicTeam,
  updateStartDate,
  commitDetailUnitNumber,
  unitLookupQuery,
  updateUnitLookupQuery,
  vehicleMileage,
  vehicleModelText,
}) {
  const viewport = useVisualViewport();
  const onePageDetail = isOfficeDetail || isMechanicDetail;
  const workLog = useWorkorderWorkLog({
    request,
    syncToken: activeWorkorder.workorder.updatedAt || activeWorkorder.workorder.updated_at || "",
    workorderId: activeWorkorder.workorder.id,
  });
  useEffect(() => {
    if (!isOfficeDetail || officeDetailState.busy || officeDetailState.error || !officeDetailState.message) return;
    const feedback = officeDetailState;
    const timer = setTimeout(() => {
      setOfficeDetailState((current) => current === feedback ? { ...current, message: "" } : current);
    }, 4000);
    return () => clearTimeout(timer);
  }, [isOfficeDetail, activeWorkorder.workorder.id, officeDetailState, setOfficeDetailState]);

  const [officeToolsOpen, setOfficeToolsOpen] = useState(() => (
    typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches
  ));
  const [officeToolView, setOfficeToolView] = useState("chat");
  const [chatAudience, setChatAudience] = useState("internal");
  useEffect(() => setChatAudience("internal"), [activeWorkorder.workorder.id]);
  useEffect(() => {
    if (!onePageDetail) return;
    const requestedTool = requestedWorkorderTool(detailSection);
    if (requestedTool) {
      setOfficeToolView(requestedTool);
      setOfficeToolsOpen(true);
    } else {
      setOfficeToolsOpen(window.matchMedia("(min-width: 1280px)").matches);
    }
  }, [activeWorkorder.workorder.id, detailSection, isMechanicDetail, onePageDetail]);
  const serializedRepairFlushRef = useRef(async () => true);
  const registerSerializedRepairFlush = useCallback((flush) => {
    serializedRepairFlushRef.current = typeof flush === "function" ? flush : async () => true;
  }, []);
  const t = (key) => interfaceText(locale, key);
  const modulePolicies = useMemo(() => Object.fromEntries([
    WORKORDER_MODULE_IDS.UNIT,
    WORKORDER_MODULE_IDS.LOCATION,
    WORKORDER_MODULE_IDS.SCHEDULE,
    WORKORDER_MODULE_IDS.ASSIGNMENT,
    WORKORDER_MODULE_IDS.CONCERN,
    WORKORDER_MODULE_IDS.DIAGNOSIS_REPAIR,
    WORKORDER_MODULE_IDS.PHOTOS,
    WORKORDER_MODULE_IDS.PARTS,
    WORKORDER_MODULE_IDS.CHAT,
    WORKORDER_MODULE_IDS.ACTIVITY,
    WORKORDER_MODULE_IDS.COMPLETION,
    WORKORDER_MODULE_IDS.ODOO,
  ].map((moduleId) => [moduleId, resolveWorkorderModulePolicy({
    moduleId,
    overrides: policyOverrides,
    role: actor.role,
    surface: WORKORDER_SURFACES.DETAIL,
    userId: actor.id,
  })])), [actor.id, actor.role, policyOverrides]);
  const unitPolicy = modulePolicies[WORKORDER_MODULE_IDS.UNIT];
  const locationPolicy = modulePolicies[WORKORDER_MODULE_IDS.LOCATION];
  const schedulePolicy = modulePolicies[WORKORDER_MODULE_IDS.SCHEDULE];
  const assignmentPolicy = modulePolicies[WORKORDER_MODULE_IDS.ASSIGNMENT];
  const concernPolicy = modulePolicies[WORKORDER_MODULE_IDS.CONCERN];
  const diagnosisRepairPolicy = modulePolicies[WORKORDER_MODULE_IDS.DIAGNOSIS_REPAIR];
  const photosPolicy = modulePolicies[WORKORDER_MODULE_IDS.PHOTOS];
  const chatPolicy = modulePolicies[WORKORDER_MODULE_IDS.CHAT];
  const completionPolicy = modulePolicies[WORKORDER_MODULE_IDS.COMPLETION];
  const supportingPaneVisible = chatPolicy.canRead;
  const canReadCustomerDocuments = isOfficeDetail && activeWorkorder.customerDocumentAccess?.canRead === true;
  const financialSourceDirty = detailFinancialSourceDirty(form, {
    ...activeWorkorder.workorder.formData,
    locationId: activeWorkorder.workorder.locationId || activeWorkorder.workorder.location?.id || "",
    unitNo: activeWorkorder.workorder.formData?.unitNo || activeWorkorder.workorder.asset?.unitNo || activeWorkorder.workorder.asset?.name || "",
    customerCompanyName: activeWorkorder.workorder.formData?.customerCompanyName || activeWorkorder.workorder.formData?.companyName || activeWorkorder.workorder.asset?.ownerName || activeWorkorder.workorder.asset?.owner_name || "",
    mechanicConcern: activeWorkorder.workorder.formData?.mechanicConcern || activeWorkorder.workorder.concern || "",
    workPerformed: activeWorkorder.workorder.workPerformed ?? activeWorkorder.workorder.formData?.workPerformed ?? "",
  });
  const documentController = useWorkorderCustomerDocuments({
    companyId: activeWorkorder.workorder.companyId || "",
    locationId: activeWorkorder.workorder.locationId || activeWorkorder.workorder.location?.id || "",
    workorderId: activeWorkorder.workorder.id,
    workorderVersion: activeWorkorder.workorder.progressVersion || 1,
    workorderStatus: detailStatus,
    active: canReadCustomerDocuments,
    autoReview: false,
    currentFinancials: true,
    canAdjustDiscount: concernPolicy.canWrite && activeWorkorder.allowedActions?.update === true && activeWorkorder.customerDocumentAccess?.canWrite === true,
    formData: form,
    sourceDirty: financialSourceDirty,
    sourceKey: JSON.stringify([activeWorkorder.workorderPricing, activeWorkorder.laborPrice,
      activeWorkorder.modules?.parts?.data, activeWorkorder.modules?.diagnosisRepair?.data]),
    onAdjustmentsChange: (adjustments, baseRevisionId) => {
      updateField("customerDocumentAdjustments", adjustments);
      updateField("customerDocumentAdjustmentBaseRevisionId", baseRevisionId);
    },
  });
  const financialFooter = canReadCustomerDocuments ? {
    projection: documentController.currentFinancialProjection,
    discountControl: <CustomerDocumentDiscountEditor inline
      adjustments={documentController.adjustments}
      projection={documentController.currentFinancialProjection}
      onChange={documentController.updateAdjustments}
      maximumOfficePercentage={actor.role === "office" ? documentController.maximumOfficePercentage : null}
      disabled={!documentController.canAdjustDiscount || Boolean(documentController.invoice) || documentController.busy} />,
    message: financialSourceDirty ? "Save changes to update totals."
      : documentController.financialError
        || (documentController.financialBusy ? "Updating totals…"
          : ["voided", "superseded"].includes(documentController.invoice?.response?.status) ? `Invoice ${documentController.invoice.response.status}`
          : documentController.summary && ["closed", "odoo_entered"].includes(detailStatus) && !documentController.invoice ? "Invoice not issued" : ""),
  } : isOfficeDetail ? { hidden: true } : null;
  const visibleConversationMessages = useMemo(() => photosPolicy.canRead
    ? conversationMessages
    : conversationMessages.map((message) => ({ ...message, attachment: null, attachments: [] })),
  [conversationMessages, photosPolicy.canRead]);
  const odooSection = detailSections.find((section) => section.id === "odoo");
  const odooController = useWorkorderOdooModule({
    enabled: Boolean(odooSection),
    eligible: isWorkorderOdooEligible(detailStatus),
    onDetailRefresh: reloadActiveWorkorder,
    workorderId: activeWorkorder.workorder.id,
  });
  const unitHistoryController = useUnitServiceHistory({
    enabled: unitPolicy.canRead,
    locale: isMechanicDetail ? locale : "en",
    workorderId: activeWorkorder.workorder.id,
  });
  const visibleDetailSections = useMemo(
    () => {
      if (isCompact && !onePageDetail) return buildCompactPhoneDetailSections(detailSections, actor.role, {
        locale: isMechanicDetail ? locale : "en",
        policyOverrides,
        userId: actor.id,
      });
      return detailSections;
    },
    [actor.id, actor.role, detailSections, isCompact, isMechanicDetail, isOfficeDetail, locale, onePageDetail, policyOverrides],
  );
  const renderedDetailSection = coerceAllowedDetailSection(detailSection, visibleDetailSections);
  const mechanicValidationActive = mechanicAction.validationField === "workPerformed"
    && !resolveWorkPerformed(form);
  const canMarkWorkDone = (isMechanicDetail || isOfficeDetail) && activeWorkorder.allowedActions?.markDone === true;
  async function runAfterSerializedRepairFlush(action) {
    if (!await serializedRepairFlushRef.current()) return false;
    return action();
  }
  const markWorkDone = () => {
    setOfficeToolsOpen(false);
    setMechanicFinish({ open: true, name: "", message: "" });
  };
  async function confirmWorkDone() {
    const finished = await runAfterSerializedRepairFlush(isOfficeDetail
      ? () => markOfficeWorkorderDone({ confirmPartsInstalled: true })
      : () => submitMechanicFinish(undefined, { confirmPartsInstalled: true }));
    if (finished) setMechanicFinish({ open: false, name: "", message: "" });
    return finished;
  }
  const markWorkDoneBusy = isOfficeDetail ? officeDetailState.busy : mechanicAction.busy === "done";
  const parent = detailParent(actor.role, isOfficeDetail, isMechanicDetail ? locale : "en");

  async function followDetailParent(event) {
    if (!isPlainPrimaryActivation(event)) return;
    event.preventDefault();
    const serial = activeWorkorder.workorder.serial;
    if (!await serializedRepairFlushRef.current()) return;
    returnToRoleWorkspace();
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (!serial) return;
      const origin = [...document.querySelectorAll("button[aria-label], [role='row'][aria-label]")]
        .find((element) => element.getAttribute("aria-label")?.includes(serial));
      origin?.focus({ preventScroll: true });
    }));
  }
  useEffect(() => {
    if (!visibleDetailSections.length || renderedDetailSection === detailSection
      || (onePageDetail && requestedWorkorderTool(detailSection))) return;
    selectDetailSection(renderedDetailSection);
  }, [detailSection, renderedDetailSection, selectDetailSection, visibleDetailSections.length, onePageDetail]);
  const canReadInternalChat = chatPolicy.canRead || Boolean(isOfficeDetail && ((concernPolicy.canRead && form.officeNotes) || (diagnosisRepairPolicy.canRead && (form.diagnosis || form.workPerformed))));
  const effectiveChatAudience = canReadCustomerDocuments && (chatAudience === "customer" || !canReadInternalChat) ? "customer" : "internal";
  useChatReceipts({
    active: chatPolicy.canRead && effectiveChatAudience === "internal" && (onePageDetail ? officeToolsOpen && officeToolView === "chat" : renderedDetailSection === "chat" || (!isCompact && showEmbeddedPreview)),
    currentUserId: actor.id,
    messages: visibleConversationMessages,
    role: isOfficeDetail ? "office" : "mechanic",
    workorderId: activeWorkorder.workorder.id,
  });
  const earlierNotes = isOfficeDetail && ((concernPolicy.canRead && form.officeNotes) || (diagnosisRepairPolicy.canRead && (form.diagnosis || form.workPerformed))) ? <details className="workorder-earlier-notes">
        <summary>Earlier notes</summary>
        {concernPolicy.canRead && form.officeNotes ? <p><strong>Office notes</strong><br />{form.officeNotes}</p> : null}
        {diagnosisRepairPolicy.canRead && form.diagnosis ? <p><strong>Diagnosis</strong><br />{form.diagnosis}</p> : null}
        {diagnosisRepairPolicy.canRead && form.workPerformed ? <p><strong>Repair completed</strong><br />{form.workPerformed}</p> : null}
      </details> : null;
  const workorderChatContent = (
    <div id={isMechanicDetail ? "mechanic-chat-section" : undefined} className="chat-content">
      <ChatThread
        messages={visibleConversationMessages}
        currentRole={isOfficeDetail ? "office" : "mechanic"}
        currentUserId={actor.id}
        locale={isMechanicDetail ? locale : "en"}
        keyboardOpen={viewport.keyboardOpen}
        viewportHeight={viewport.viewportHeight}
      />
      {chatPolicy.canWrite && activeWorkorder.allowedActions?.sendMessage ? (
        <ChatComposer
          onSend={sendWorkorderChat}
          sending={mechanicAction.busy === "chat"}
          placeholder={t("chat.message")}
          textareaLabel={t("chat.messageLabel")}
          cameraLabel={isOfficeDetail ? "Take or add photo" : t("chat.takePhoto")}
          sendLabel={t("chat.send")}
          locale={locale}
          compact={isMechanicDetail}
          quickActions={isMechanicDetail ? localizedMechanicHelpActions(locale) : []}
          allowAttachments={photosPolicy.canRead}
        />
      ) : null}
      {chatPolicy.canWrite && !activeWorkorder.allowedActions?.sendMessage ? (
        <p className="workorder-chat-unavailable" role="status">
          {assignedMechanicIds.length
            ? t("chat.readOnly")
            : t("chat.assignMechanic")}
        </p>
      ) : null}
      <MechanicActionMessage action={mechanicAction} validationActive={mechanicValidationActive} />
    </div>
  );


  const detailModules = (<WorkorderDetailSections
            financialFooter={financialFooter}
            customerAuthorization={documentController.summary}
            activeWorkorder={activeWorkorder}
            actorId={actor.id}
            actorRole={actor.role}
            assignedMechanicIds={assignedMechanicIds}
            conversationMessages={conversationMessages}
            detailMechanicNames={detailMechanicNames}
            detailSection={renderedDetailSection}
            detailSections={visibleDetailSections}
            modulePolicies={modulePolicies}
            detailStatus={detailStatus}
            filledPartCount={filledPartCount}
            form={form}
            isCompact={isCompact}
            isMechanicDetail={isMechanicDetail}
            isOfficeDetail={isOfficeDetail}
            mapsConfig={mapsConfig}
            mechanicAction={mechanicAction}
            mechanicMapLocation={mechanicMapLocation}
            mechanicMapVehicle={mechanicMapVehicle}
            mechanicProgress={mechanicProgress}
            mechanicValidationField={mechanicValidationActive ? mechanicAction.validationField : ""}
            mechanicUnitType={mechanicUnitType}
            mechanicVehicleLabel={mechanicVehicleLabel}
            officeAssignment={officeAssignment}
            officeAssignmentChanged={officeAssignmentChanged}
            officeDetailState={officeDetailState}
            officeLocations={officeLocations}
            odooAccess={odooSection?.access}
            odooController={odooController}
            pendingPartCount={pendingPartCount}
            selectedVehicle={selectedVehicle}
            vehicleLookup={vehicleLookup}
            visibleTimeline={visibleTimeline}
            locale={locale}
            workorderChatContent={workorderChatContent}
            applyVehicle={applyVehicle}
            reloadActiveWorkorder={reloadActiveWorkorder}
            onRegisterSerializedRepairFlush={registerSerializedRepairFlush}
            saveActiveUsedParts={saveActiveUsedParts}
            saveOfficeWorkorder={saveOfficeWorkorder}
            openOfficeCancel={() => { setOfficeToolsOpen(false); openOfficeCancel(); }}
            openOfficeReturn={() => { setOfficeToolsOpen(false); openOfficeReturn(); }}
            selectOfficeLocation={selectOfficeLocation}
            setDetailSection={selectDetailSection}
            setOfficeAssignment={setOfficeAssignment}
            updateActiveUsedParts={updateActiveUsedParts}
            updateActiveLaborHours={updateActiveLaborHours}
            updateField={updateField}
            updateOfficeMechanicTeam={updateOfficeMechanicTeam}
            updateStartDate={updateStartDate}
            onUnitNumberCommit={commitDetailUnitNumber}
            unitLookupQuery={unitLookupQuery}
            updateUnitNumber={updateUnitLookupQuery}
            unitHistoryController={unitHistoryController}
            vehicleMileage={vehicleMileage}
            vehicleModelText={vehicleModelText}
            acceptOpenedMechanicWorkorder={acceptOpenedMechanicWorkorder}
            openMechanicFinish={markWorkDone}
            markOfficeWorkorderDone={markWorkDone}
            openOfficeClose={() => {
              setOfficeToolsOpen(false);
              setOfficeDetailState((current) => ({ ...current, message: "" }));
              setOfficeCloseOpen(true);
            }}
          />);
  const officeToolViews = [
    ...(canReadInternalChat || canReadCustomerDocuments ? [{ id: "chat", label: chatPolicy.canRead || canReadCustomerDocuments ? (isMechanicDetail ? t("detail.helpFromOffice") : "Chat") : "Notes", content: canReadCustomerDocuments
      ? <WorkorderChatWorkspace
          audience={effectiveChatAudience}
          onAudienceChange={setChatAudience}
          canReadInternal={canReadInternalChat}
          canReadCustomer={canReadCustomerDocuments}
          canSendCustomer={activeWorkorder.customerDocumentAccess?.canWrite === true}
          internalContent={<>{earlierNotes}{chatPolicy.canRead ? workorderChatContent : null}</>}
          companyId={activeWorkorder.workorder.companyId || ""}
          locationId={activeWorkorder.workorder.locationId || activeWorkorder.workorder.location?.id || ""}
          workorderId={activeWorkorder.workorder.id}
          customerDocument={documentController.invoice || documentController.estimate}
          onPrepareEstimate={() => setOfficeToolView("customer-documents")}
        />
      : <>{earlierNotes}{chatPolicy.canRead ? workorderChatContent : null}</> }] : []),
    ...(canReadCustomerDocuments ? [{
      id: "customer-documents",
      label: "Documents",
      content: <WorkorderCustomerDocumentsPanel
        actorRole={actor.role}
        canWrite={activeWorkorder.customerDocumentAccess?.canWrite === true}
        controller={documentController}
        active={officeToolsOpen && officeToolView === "customer-documents"}
        autoReview={false}
        companyId={activeWorkorder.workorder.companyId || ""}
        locationId={activeWorkorder.workorder.locationId || activeWorkorder.workorder.location?.id || ""}
        workorderId={activeWorkorder.workorder.id}
        workorderVersion={activeWorkorder.workorder.progressVersion || 1}
        workorderStatus={detailStatus}
      />,
    }] : []),
    ...(["admin", "office", "mechanic"].includes(actor.role) ? [{
      id: "service",
      label: "Service",
      content: <>
        <VehicleServicePlans
          workorderId={activeWorkorder.workorder.id}
          companyId={activeWorkorder.workorder.companyId}
          assetId={activeWorkorder.workorder.assetId || activeWorkorder.workorder.asset?.id || ""}
          customerId={activeWorkorder.workorder.formData?.customerAccountId || activeWorkorder.workorder.customerAccountId || ""}
          unitName={activeWorkorder.workorder.formData?.unitNo || activeWorkorder.workorder.asset?.unitNo || "Vehicle"}
          active={officeToolsOpen && officeToolView === "service"}
        />
        <InspectionMaintenancePanel
          key={activeWorkorder.workorder.id}
          recordKind="workorder"
          recordId={activeWorkorder.workorder.id}
          unitType={form.unitType}
          refreshKey={detailStatus}
          embedded
          hideWhenEmpty
        />
      </>,
    }] : []),
    ...(canPrint ? [{
      id: "archive",
      label: "Archived workorder",
      secondary: true,
      content: <div className="workorder-tools-preview-actions">
        <Button variant="secondary" type="button" onClick={() => { setOfficeToolsOpen(false); printWorkorders(); }}>{primaryActionLabel}</Button>
      </div>,
    }] : []),
    ...["activity", "completion", "odoo"].flatMap((id) => {
      const section = visibleDetailSections.find((entry) => entry.id === id);
      return section ? [{ id, secondary: id !== "completion" || detailStatus !== "mechanic_done", label: isMechanicDetail ? section.label : id === "activity" ? "Activity" : id === "completion" ? "Review" : section.label, content: <>{id === "completion" && officeDetailState.error && officeDetailState.message ? <p role="alert">{officeDetailState.message}</p> : null}{cloneElement(detailModules, { detailSections: [section], detailSection: id, supportingOnly: true })}</> }] : [];
    }),
  ];

  return (
    <main
      className={`prototype workorder-detail-page ${isMechanicDetail ? "mechanic-detail-page" : ""} ${viewport.keyboardOpen ? "is-keyboard-open" : ""}`.trim()}
      data-keyboard-open={viewport.keyboardOpen ? "true" : "false"}
      data-detail-section={renderedDetailSection}
      style={{
        "--workorder-visual-viewport-height": viewport.viewportHeight ? `${viewport.viewportHeight}px` : "100dvh",
        "--workorder-visual-viewport-offset-top": `${viewport.viewportOffsetTop}px`,
      }}
    >
      <LaborDateDialog workorderId={activeWorkorder.workorder.id} serial={activeWorkorder.workorder.serial} controller={workLog} />
      {canPrint ? <BrowserPrintDocument payload={browserPrintPayload} /> : null}
      <WorkorderDetailSurface
        locale={isMechanicDetail ? locale : "en"}
        previewOpen={onePageDetail ? officeToolsOpen : !isPhone && supportingPaneVisible && showEmbeddedPreview}
        presentation={onePageDetail ? "one-page" : "panel"}
        controlRef={formRef}
        context={{
          parent: { ...parent, onClick: followDetailParent },
          current: activeWorkorder.workorder.serial || t("detail.workorder"),
          title: unitPolicy.canRead
            ? activeWorkorder.workorder.asset?.unitNo || activeWorkorder.workorder.asset?.name || t("detail.workorder")
            : t("detail.workorder"),
          subtitle: activeWorkorder.workorder.serial,
          status: <>
              {isMechanicDetail && mechanicProgress && (
                (concernPolicy.canWrite && activeWorkorder.allowedActions?.saveConcern)
                || (diagnosisRepairPolicy.canWrite && activeWorkorder.allowedActions?.saveNotes)
              ) ? <MechanicProgressStatus status={mechanicProgress.status} error={mechanicProgress.error} localeText={t} iconOnly /> : null}
              <WorkorderActivityStatus controller={workLog} lifecycleStatus={detailStatus} lifecycleLabel={currentStatusLabel} />
            </>,
          actions: (
            <>
              {isOfficeDetail && concernPolicy.canWrite && activeWorkorder.allowedActions?.update ? (
                <button
                  className="detail-save-button"
                  type="button"
                  onClick={saveOfficeWorkorder}
                  disabled={officeDetailState.busy}
                  aria-label={officeDetailState.busy ? "Saving workorder" : "Save workorder"}
                  title={officeDetailState.busy ? "Saving workorder" : officeDetailState.message || "Save workorder"}
                >
                  <Save01 />
                </button>
              ) : null}
              {isOfficeDetail && !officeDetailState.error && officeDetailState.message ? (
                <span className="detail-action-feedback" role="status">{officeDetailState.message}</span>
              ) : null}
              {isMechanicDetail && assignmentPolicy.canWrite && activeWorkorder.allowedActions?.accept ? (
                <button
                  className="detail-close-workorder-button"
                  type="button"
                  onClick={acceptOpenedMechanicWorkorder}
                  disabled={Boolean(mechanicAction.busy)}
                  aria-label={t("detail.acceptStart")}
                >
                  <CheckCircle />
                  <span>{mechanicAction.busy === "accept" ? t("detail.accepting") : t("detail.acceptWork")}</span>
                </button>
              ) : null}
              {onePageDetail && canMarkWorkDone ? <WorkDoneButton type="button" onClick={markWorkDone} busy={markWorkDoneBusy} disabled={Boolean(mechanicAction.busy) || officeDetailState.busy} label={t("completion.workDone")} busyLabel={t("completion.submitting")} /> : null}
              {onePageDetail && officeToolViews.length > 0 ? <PreviewToggle open={officeToolsOpen} onToggle={() => setOfficeToolsOpen((open) => !open)} controls="workorder-preview-panel" openLabel={t("preview.openWorkorderTools")} closeLabel={t("preview.closeWorkorderTools")} /> : null}
              {!onePageDetail && !isPhone && supportingPaneVisible ? (
                <PreviewToggle
                  open={showEmbeddedPreview}
                  onToggle={toggleWorkorderTools}
                  controls="workorder-preview-panel"
                  openLabel={t("preview.openWorkorderTools")}
                  closeLabel={t("preview.closeWorkorderTools")}
                />
              ) : null}
            </>
          ),
        }}
        summary={{
          concern: concernPolicy.canRead ? form.mechanicConcern : "",
          customer: unitPolicy.canRead ? form.customerCompanyName : "",
          dates: schedulePolicy.canRead ? formatUiDateRange(form.workStartDate, form.workEndDate, { locale }) : "",
          location: locationPolicy.canRead ? detailLocationName : "",
          mechanics: assignmentPolicy.canRead ? detailMechanicNames : "",
          unit: unitPolicy.canRead ? form.unitNo || mechanicAsset.unitNo || mechanicAsset.name : "",
          unitType: unitPolicy.canRead
            ? (isMechanicDetail
              ? localizedUnitType(form.unitType || mechanicAsset.unitType, locale) || t("detail.unit")
              : form.unitType || mechanicAsset.unitType || "Unit")
            : (isMechanicDetail ? t("detail.workorder") : "Workorder"),
          actions: canMarkWorkDone && !isCompact ? (
              <WorkDoneButton
                type="button"
                onClick={markWorkDone}
                busy={markWorkDoneBusy}
                disabled={isOfficeDetail
                  ? officeDetailState.busy
                  : Boolean(mechanicAction.busy) && mechanicAction.busy !== "done"}
                label={t("completion.workDone")}
                busyLabel={t("completion.submitting")}
              />
            ) : null,
          children: (
            <>
            <InspectionSourceReferences
              detailStatus={detailStatus}
              inspectionContext={activeWorkorder.inspectionContext}
              inspectionContextUnavailable={activeWorkorder.inspectionContextUnavailable}
              actorRole={actor.role}
            />
            <MechanicActionMessage action={mechanicAction} validationActive={mechanicValidationActive} />
            {officeDetailState.error && officeDetailState.message ? (
              <p className="mechanic-action-message is-validation-warning" role="alert">
                <AlertCircle aria-hidden="true" />
                <strong>{officeDetailState.message}</strong>
              </p>
            ) : null}
            </>
          ),
        }}
        sections={{
          items: visibleDetailSections,
          activeId: renderedDetailSection,
          onSelect: selectDetailSection,
          preferenceKey: `workorder.sectionOrder.v1:${actor.id}:${actor.role}:detail`,
        }}
        supportingPane={onePageDetail
          ? <WorkorderToolsPanel key={activeWorkorder.workorder.id} open={officeToolsOpen} onClose={() => setOfficeToolsOpen(false)} activeView={officeToolView} onViewChange={setOfficeToolView} views={officeToolViews} />
          : !isCompact && supportingPaneVisible
            ? <WorkorderToolsPanel
                key={activeWorkorder.workorder.id}
                open={showEmbeddedPreview}
                onClose={toggleWorkorderTools}
                activeView="chat"
                views={[{
                  id: "chat",
                  label: isMechanicDetail ? t("detail.helpFromOffice") : "Chat",
                  content: workorderChatContent,
                  attention: workorderNeedsChatAttention(detailStatus),
                }]}
              />
            : null}
      >
          {!visibleDetailSections.length ? (
            <div className="mechanic-empty-state" role="status">
              <strong>{t("detail.noModules")}</strong>
              <span>{t("detail.noModulesHelp")}</span>
            </div>
          ) : null}

          {onePageDetail ? cloneElement(detailModules, {
            detailSections: mainWorkorderSections(visibleDetailSections),
          }) : detailModules}
      </WorkorderDetailSurface>

      {canPrint ? <PrintModal state={printState} range={range} locale={isMechanicDetail ? locale : "en"} onCreateRevision={printRevisedCopy} onClose={() => setPrintState({ open: false, stage: "idle", message: "" })} /> : null}

      {completionPolicy.canWrite && canMarkWorkDone && mechanicFinish.open ? (
        <WorkDoneConfirmationDialog key={activeWorkorder.workorder.id} locale={locale}
          busy={markWorkDoneBusy}
          message={isOfficeDetail ? officeDetailState.message : mechanicAction.message}
          onCancel={() => setMechanicFinish({ open: false, name: "", message: "" })}
          onConfirm={confirmWorkDone} />
      ) : null}

      {completionPolicy.canWrite && officeCloseOpen ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setOfficeCloseOpen(false)}>
          <form className="office-close-modal" role="dialog" aria-modal="true" aria-label="Approve workorder" onSubmit={closeOfficeWorkorder}>
            <button className="close-button" type="button" onClick={() => setOfficeCloseOpen(false)} aria-label="Close review"><XClose /></button>
            <h2>Approve workorder?</h2>
            <p className="office-close-modal-copy">This sends the completed workorder to the surveillance team's Odoo queue.</p>
            <Field label="Approval note (optional)">
              <NarrativeField rows="3" value={officeCloseNote} onChange={(event) => setOfficeCloseNote(event.target.value)} placeholder="Add an approval note" />
            </Field>
            {officeDetailState.message ? <p className="mechanic-completion-message" role={officeDetailState.error ? "alert" : "status"}>{officeDetailState.message}</p> : null}
            <div className="mechanic-completion-actions">
              <Button variant="secondary" type="button" onClick={() => setOfficeCloseOpen(false)}>Cancel</Button>
              <ApproveButton type="submit" busy={officeDetailState.busy} label="Approve workorder" />
            </div>
          </form>
        </div>
      ) : null}

      {completionPolicy.canWrite && officeReturn.open ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !officeDetailState.busy && setOfficeReturn({ open: false, reason: "", categories: [], message: "" })}>
          <form className="office-handoff-modal" role="dialog" aria-modal="true" aria-label="Return workorder to mechanic" onSubmit={returnOfficeWorkorder}>
            <button className="close-button" type="button" onClick={() => setOfficeReturn({ open: false, reason: "", categories: [], message: "" })} disabled={officeDetailState.busy} aria-label="Close return dialog"><XClose /></button>
            <h2>Return to mechanic?</h2>
            <p>Explain what needs correction. The workorder will return to active work and the mechanic will see this request.</p>
            <Field label="Reason">
              <NarrativeField rows="4" required minLength="2" maxLength="1000" value={officeReturn.reason} onChange={(event) => setOfficeReturn((current) => ({ ...current, reason: event.target.value, message: "" }))} autoFocus />
            </Field>
            <OperationalCheckboxGroup
              legend="What needs attention? (optional)"
              options={RETURN_CATEGORIES}
              selectedValues={officeReturn.categories}
              onChange={(categories) => setOfficeReturn((current) => ({
                ...current,
                categories,
                message: "",
              }))}
            />
            {officeReturn.message ? <p className="mechanic-completion-message" role="alert">{officeReturn.message}</p> : null}
            <div className="mechanic-completion-actions">
              <Button type="button" onClick={() => setOfficeReturn({ open: false, reason: "", categories: [], message: "" })} disabled={officeDetailState.busy}>Keep in review</Button>
              <Button variant="primary" type="submit" disabled={officeDetailState.busy || officeReturn.reason.trim().length < 2}>{officeDetailState.busy ? "Returning..." : "Return to mechanic"}</Button>
            </div>
          </form>
        </div>
      ) : null}

      {completionPolicy.canWrite && officeCancel.open ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !officeDetailState.busy && setOfficeCancel({ open: false, reason: "", message: "" })}>
          <form className="office-handoff-modal" role="dialog" aria-modal="true" aria-label="Cancel workorder" onSubmit={cancelOfficeWorkorder}>
            <button className="close-button" type="button" onClick={() => setOfficeCancel({ open: false, reason: "", message: "" })} disabled={officeDetailState.busy} aria-label="Close cancellation dialog"><XClose /></button>
            <h2>Cancel workorder?</h2>
            <p><strong>{activeWorkorder.workorder.serial}</strong> will leave active queues. Assignments and outstanding part commitments will be released. This action remains in Activity.</p>
            <Field label="Cancellation reason">
              <NarrativeField rows="4" required minLength="2" maxLength="1000" value={officeCancel.reason} onChange={(event) => setOfficeCancel({ open: true, reason: event.target.value, message: "" })} autoFocus />
            </Field>
            {officeCancel.message ? <p className="mechanic-completion-message" role="alert">{officeCancel.message}</p> : null}
            <div className="mechanic-completion-actions">
              <Button type="button" onClick={() => setOfficeCancel({ open: false, reason: "", message: "" })} disabled={officeDetailState.busy}>Keep workorder</Button>
              <Button variant="danger" type="submit" disabled={officeDetailState.busy || officeCancel.reason.trim().length < 2}>{officeDetailState.busy ? "Cancelling..." : "Cancel workorder"}</Button>
            </div>
          </form>
        </div>
      ) : null}
    </main>
  );
}
