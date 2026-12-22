import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Plus,
  Printer,
  QrCode01,
  RefreshCw01,
  XClose,
} from "@untitledui/icons";
import { Button } from "../../components/ui/Button.jsx";
import { Checkbox } from "../../components/ui/Checkbox.jsx";
import { IconButton } from "../../components/ui/IconButton.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { CheckpointCollection } from "../../components/ui/CheckpointCollection.jsx";
import { useCheckpointPages } from "../../components/operations/useCheckpointPages.js";
import { readCheckpointPosition } from "../../components/operations/checkpoint-position.js";
import { api } from "../../lib/api.js";
import { serializedUnitSourceView } from "./part-serialization-source-model.js";
import { StockIntakeControl } from "../../components/inventory/StockIntakeControl.jsx";

function quantity(value) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(
    Number(value || 0),
  );
}

function unitStatus(status) {
  return (
    {
      in_stock: "In stock",
      reserved: "Reserved",
      issued: "Issued",
      installed_pending_approval: "Install pending approval",
      installed: "Installed",
      removed: "Removed",
      returned: "Returned",
      scrapped: "Scrapped",
      pending: "Pending",
    }[status] || status
  );
}

function eventLabel(type) {
  return (
    {
      receipt_staged: "Receipt staged",
      receipt_confirmed: "Receipt confirmed",
      receipt_recorded: "Created",
      reconciliation_required: "Reconciliation required",
      issued: "Issued to work order",
      installed: "Installed",
      returned: "Returned",
      void: "Voided",
    }[type] || String(type || "Updated").replaceAll("_", " ")
  );
}

function eventContext(event) {
  const references = [];
  if (event.workorderSerial)
    references.push(`Work order ${event.workorderSerial}`);
  const asset = event.asset?.unitNo || event.asset?.name;
  if (asset) references.push(`Unit ${asset}`);
  if (!references.length && event.providerReference)
    references.push(event.providerReference);
  return references.join(" · ");
}

function custodyEventContext(event) {
  const details = event?.details || {};
  return [
    details.evidence,
    details.receiptEvidence,
    details.externalReference,
    details.dispositionDate,
  ]
    .filter(Boolean)
    .join(" · ");
}

function dateTime(value) {
  if (!value) return "Unknown time";
  return new Date(value).toLocaleString();
}

function custodyHolder(unit) {
  if (unit?.custodyHolderLabel) return unit.custodyHolderLabel;
  const base = unit?.custodyHolderType || unit?.locationName || "";
  return unit?.custodyBinLocation
    ? `${base} · ${unit.custodyBinLocation}`
    : base;
}

const CONDITION_LABELS = {
  new: "New",
  serviceable_used: "Reusable",
  refurbished: "Refurbished",
  needs_repair: "Needs repair",
  unserviceable: "Unserviceable",
  unknown: "Not classified",
};
const UNIT_STATE_OPTIONS = [
  ["available", "Available"],
  ["in_stock", "In stock"],
  ["reserved", "Reserved"],
  ["issued", "Issued"],
  ["installed_pending_approval", "Install pending approval"],
  ["installed", "Installed"],
  ["removed", "Removed"],
  ["returned", "Returned"],
  ["scrapped", "Scrapped"],
];
const isAvailableForUse = (unit) =>
  unit?.status === "in_stock" &&
  unit?.custodyHolderType === "inventory_location" &&
  (["new", "serviceable_used", "refurbished"].includes(unit?.conditionCode) ||
    (unit?.conditionCode === "unknown" && unit?.custodyLegacyAvailable === true));

function reusePath(path, values) {
  const query = new URLSearchParams(
    Object.entries(values)
      .filter(
        ([, value]) => value !== "" && value !== null && value !== undefined,
      )
      .map(([key, value]) => [key, String(value)]),
  );
  return `${path}?${query}`;
}

export function PartSerializationPanel({
  initialUnitId = "",
  item,
  location,
  companyId = "",
  actorId = "",
  onBack,
  onInventoryChanged,
  onAddStock,
  onMarkDamaged,
  showAddAction = true,
  readOnly = false,
}) {
  const rootRef = useRef(null);
  const backRef = useRef(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [quantityToCreate, setQuantityToCreate] = useState("1");
  const [intakeCondition, setIntakeCondition] = useState("new");
  const [conditionEvidence, setConditionEvidence] = useState("");
  const [intakeBinLocation, setIntakeBinLocation] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdBatch, setCreatedBatch] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedUnitId, setSelectedUnitId] = useState("");
  const [selectedUnit, setSelectedUnit] = useState(null);
  const [unitLoading, setUnitLoading] = useState(false);
  const [unitError, setUnitError] = useState("");
  const [custodyCondition, setCustodyCondition] = useState("");
  const [custodyUnitState, setCustodyUnitState] = useState("");
  const [custodyRefreshVersion, setCustodyRefreshVersion] = useState(0);
  const [custodyDetail, setCustodyDetail] = useState(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionBin, setCorrectionBin] = useState("");
  const [correctionEvidence, setCorrectionEvidence] = useState("");
  const [correctionSaving, setCorrectionSaving] = useState(false);
  const [correctionError, setCorrectionError] = useState("");
  const [pendingCorrection, setPendingCorrection] = useState(null);
  const [correctionRetryAllowed, setCorrectionRetryAllowed] = useState(false);
  const unitHistory = [...(selectedUnit?.events || []).map(event=>({...event,context:eventContext(event)}))];
  for(const event of custodyDetail?.unit?.timeline || []) {
    const type=event.eventType || 'updated';
    if(unitHistory.some(existing=>eventLabel(existing.type).toLowerCase()===eventLabel(type).toLowerCase() && (eventLabel(type).toLowerCase()==='created'||existing.at===event.at)))continue;
    unitHistory.push({...event,type,context:custodyEventContext(event)});
  }
  unitHistory.sort((a,b)=>new Date(a.at)-new Date(b.at));
  const canMarkDamaged=unit=>unit?.status==='in_stock' && unit?.custodyHolderType==='inventory_location' && unit?.custodyLocationId===location.locationId;
  const selectedUnitSource = serializedUnitSourceView(selectedUnit?.source);
  const currentUnit = custodyDetail?.unit || selectedUnit;
  const unitBin = currentUnit?.custodyBinLocation?.trim();
  const isAtSelectedLocation = currentUnit?.custodyHolderType === "inventory_location" &&
    (!currentUnit.custodyLocationId || currentUnit.custodyLocationId === location.locationId);
  const partStorageBin = isAtSelectedLocation ? location.binLocation?.trim() : "";
  const currentWhereabouts = isAtSelectedLocation
    ? [location.locationName || selectedUnit?.locationName || "Inventory", unitBin || partStorageBin].filter(Boolean).join(" · ")
    : custodyHolder(currentUnit);
  const selectedUnitUsesInternalTrackingId =
    selectedUnit?.source?.type === "legacy_tracking" ||
    /^LEGACY-/.test(selectedUnit?.serialNumber || "");
  const filteredFallbackUnits = (data?.units || []).filter(
    (unit) => !custodyCondition || unit.conditionCode === custodyCondition,
  );

  const endpoint = `/api/office/inventory/parts/${encodeURIComponent(item.catalogPartId)}/locations/${encodeURIComponent(location.locationId)}/units`;
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api(endpoint));
    } catch (nextError) {
      setError(nextError.message);
    } finally {
      setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    setCreatedBatch(null);
    setConfirmed(false);
    setQuantityToCreate("1");
    setIntakeCondition("new");
    setConditionEvidence("");
    setIntakeBinLocation("");
    setCreateOpen(false);
    setSelectedUnitId(initialUnitId);
    setSelectedUnit(null);
    setUnitError("");
    setCustodyCondition("");
    setCustodyUnitState("");
    setCustodyDetail(null);
    setCorrectionOpen(false);
    setCorrectionBin("");
    setCorrectionEvidence("");
    setCorrectionError("");
    load();
  }, [load, initialUnitId]);

  const custodyEnabled = Boolean(data && !["quantity", "measured_bulk"].includes(data.part?.trackingMode) && companyId && location?.locationId && item?.catalogPartId);
  const custodyKey = `part-serialization-custody:${JSON.stringify([companyId, location?.locationId || "", item?.catalogPartId || "", custodyCondition, custodyUnitState])}`;
  const fetchCustodyPage = useCallback((page, { signal }) => api(reusePath(`/api/inventory-reuse/stock/${encodeURIComponent(item.catalogPartId)}/units`, {
    companyId, locationId: location.locationId, condition: custodyCondition, unitState: custodyUnitState, limit: 25, page,
  }), { signal }), [companyId, custodyCondition, custodyUnitState, item?.catalogPartId, location?.locationId]);
  const custodyInitialPage = useMemo(() => readCheckpointPosition(custodyKey)?.page || 1, [custodyKey]);
  const custodyUnits = useCheckpointPages({ queryKey: custodyKey, fetchPage: fetchCustodyPage, enabled: custodyEnabled, refreshKey: custodyRefreshVersion, initialPage: custodyInitialPage, getItemKey: (unit) => unit.id });

  useEffect(() => {
    if (!selectedUnitId) return undefined;
    let active = true;
    setUnitLoading(true);
    setUnitError("");
    api(`/api/office/inventory/units/${encodeURIComponent(selectedUnitId)}`)
      .then((result) => {
        if (!active) return;
        if (initialUnitId === selectedUnitId && (result.id !== selectedUnitId ||
          result.catalogPartId !== item.catalogPartId || result.locationId !== location.locationId)) {
          setUnitError("This serialized unit is unavailable for this part at this location.");
          return;
        }
        setSelectedUnit(result);
      })
      .catch((nextError) => {
        if (active) setUnitError(nextError.message);
      })
      .finally(() => {
        if (active) setUnitLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedUnitId, initialUnitId, item.catalogPartId, location.locationId]);

  useEffect(() => {
    if (!selectedUnitId || !companyId || !location?.locationId)
      return undefined;
    let active = true;
    setCustodyDetail(null);
    api(
      reusePath(
        `/api/inventory-reuse/units/${encodeURIComponent(selectedUnitId)}`,
        { companyId, locationId: location.locationId },
      ),
    )
      .then((result) => {
        if (active) setCustodyDetail(result);
      })
      .catch(() => {
        if (active) setCustodyDetail(null);
      });
    return () => {
      active = false;
    };
  }, [companyId, location?.locationId, selectedUnitId]);

  useEffect(() => {
    if (!selectedUnitId || !actorId || !companyId || !location?.locationId)
      return;
    try {
      setPendingCorrection(
        JSON.parse(
          window.sessionStorage.getItem(
            `inventory-bin-correction:${actorId}:${companyId}:${location.locationId}:${selectedUnitId}`,
          ) || "null",
        ),
      );
      setCorrectionRetryAllowed(false);
    } catch {
      setPendingCorrection(null);
      setCorrectionRetryAllowed(false);
    }
  }, [actorId, companyId, location?.locationId, selectedUnitId]);

  useEffect(() => {
    if (selectedUnitId) backRef.current?.focus();
  }, [selectedUnitId]);

  function returnToUnits() {
    const unitId = selectedUnitId;
    setSelectedUnitId("");
    setSelectedUnit(null);
    setCustodyDetail(null);
    setUnitError("");
    window.requestAnimationFrame(() =>
      rootRef.current?.querySelector(`[data-unit-id="${unitId}"]`)?.focus(),
    );
  }

  async function correctBin() {
    const unit = custodyDetail?.unit;
    if (
      !unit ||
      !actorId ||
      !companyId ||
      !location?.locationId ||
      correctionSaving ||
      (!pendingCorrection && !correctionEvidence.trim())
    )
      return;
    const recoveryKey = `inventory-bin-correction:${actorId}:${companyId}:${location.locationId}:${unit.id}`;
    if (pendingCorrection && !correctionRetryAllowed) {
      setCorrectionError("Check the saved correction before retrying.");
      return;
    }
    const request = pendingCorrection || {
      path: "/api/inventory-reuse/location-correction",
      body: {
        companyId,
        locationId: location.locationId,
        unitId: unit.id,
        custodyVersion: unit.custodyVersion,
        holderType: "inventory_location",
        binLocation: correctionBin.trim(),
        externalReference: unit.custodyExternalReference || "",
        evidence: correctionEvidence.trim(),
        idempotencyKey: crypto.randomUUID(),
      },
    };
    if (!pendingCorrection) {
      try {
        window.sessionStorage.setItem(recoveryKey, JSON.stringify(request));
        setPendingCorrection(request);
      } catch {
        setCorrectionError(
          "This correction cannot be saved until session storage is available.",
        );
        return;
      }
    }
    setCorrectionSaving(true);
    setCorrectionError("");
    setCorrectionRetryAllowed(false);
    try {
      await api(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      window.sessionStorage.removeItem(recoveryKey);
      setPendingCorrection(null);
      setCorrectionRetryAllowed(false);
      const refreshed = await api(
        reusePath(`/api/inventory-reuse/units/${encodeURIComponent(unit.id)}`, {
          companyId,
          locationId: location.locationId,
        }),
      );
      setCustodyDetail(refreshed);
      setCorrectionOpen(false);
      setCorrectionEvidence("");
    } catch (error) {
      if (error.status === 409) {
        window.sessionStorage.removeItem(recoveryKey);
        setPendingCorrection(null);
        setCorrectionRetryAllowed(false);
      }
      setCorrectionError(
        !error.status || error.status >= 500
          ? `${error.message || "The outcome is unknown."} Check the saved correction before retrying.`
          : error.message || "The bin correction could not be saved.",
      );
    } finally {
      setCorrectionSaving(false);
    }
  }
  async function checkCorrection() {
    const unit = custodyDetail?.unit;
    const key = `inventory-bin-correction:${actorId}:${companyId}:${location.locationId}:${unit?.id}`;
    try {
      const request = JSON.parse(window.sessionStorage.getItem(key) || "null");
      if (!request?.body?.idempotencyKey) return;
      await api(
        reusePath(
          `/api/inventory-reuse/operations/${encodeURIComponent(request.body.idempotencyKey)}`,
          { companyId, locationId: location.locationId },
        ),
      );
      window.sessionStorage.removeItem(key);
      setPendingCorrection(null);
      setCorrectionRetryAllowed(false);
      const refreshed = await api(
        reusePath(`/api/inventory-reuse/units/${encodeURIComponent(unit.id)}`, {
          companyId,
          locationId: location.locationId,
        }),
      );
      setCustodyDetail(refreshed);
      setCorrectionOpen(false);
      setCorrectionError("");
    } catch (error) {
      if (error.code === "INVENTORY_REUSE_OPERATION_NOT_FOUND") {
        setCorrectionRetryAllowed(true);
        setCorrectionError(
          "No committed correction was found. Retry the saved correction.",
        );
        return;
      }
      setCorrectionError(
        error.message || "The saved correction is not yet confirmed.",
      );
    }
  }

  async function createUnits(event) {
    event.preventDefault();
    const parsedQuantity = Number(quantityToCreate);
    if (
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity < 1 ||
      parsedQuantity > 500
    ) {
      setError("Enter a whole quantity from 1 to 500.");
      return;
    }
    if (!confirmed) {
      setError(
        "Confirm that these physical units are present at this location.",
      );
      return;
    }
    setCreating(true);
    setError("");
    try {
      const result = await api(endpoint, {
        method: "POST",
        body: JSON.stringify({
          quantity: parsedQuantity,
          confirmation: "physically_present_at_location",
          conditionCode: intakeCondition,
          conditionEvidence: conditionEvidence.trim(),
          binLocation: intakeBinLocation.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setCreatedBatch(result.batch);
      setConfirmed(false);
      setQuantityToCreate("1");
      setCreateOpen(false);
      await load();
      setCustodyRefreshVersion((version) => version + 1);
      onInventoryChanged?.();
    } catch (nextError) {
      setError(nextError.message);
    } finally {
      setCreating(false);
    }
  }

  if (!loading && data && ["quantity", "measured_bulk"].includes(data.part.trackingMode)) {
    const uom = data.part.canonicalUomCode || data.part.uomCode;
    return <div className="inventory-quantity-stock">
      {onBack ? <button className="inventory-detail-back" type="button" onClick={onBack}><ArrowLeft />All locations</button> : null}
      <header><h3>{location.locationName}</h3><p>{data.part.trackingMode === "quantity" ? "Quantity tracked" : "Measured or bulk"}</p></header>
      {error ? <p role="alert">{error}</p> : null}
      <dl>
        <div><dt>On hand</dt><dd>{quantity(data.location.localQuantityOnHand)} {uom}</dd></div>
        <div><dt>Reserved</dt><dd>{quantity(data.location.localQuantityReserved)} {uom}</dd></div>
        <div><dt>Available</dt><dd>{quantity(Math.max(0, data.location.localQuantityOnHand - data.location.localQuantityReserved))} {uom}</dd></div>
      </dl>
      {!readOnly ? <StockIntakeControl catalogPartId={item.catalogPartId} locationId={location.locationId} initialData={data} onReceived={async () => { await load(); onInventoryChanged?.(); }} /> : null}
    </div>;
  }

  return (
    <div className="inventory-serial-drilldown" ref={rootRef}>
      {selectedUnitId || onBack ? <button
        className="inventory-detail-back"
        ref={backRef}
        type="button"
        onClick={selectedUnitId ? returnToUnits : onBack}
      >
        <ArrowLeft />
        {selectedUnitId ? "Serialized units" : "All locations"}
      </button> : null}

      {loading ? (
        <div className="inventory-serial-loading">
          <RefreshCw01 className="loading-icon" />
          Loading stock
        </div>
      ) : null}
      {error ? (
        <p className="ops-error" role="alert">
          {error}
        </p>
      ) : null}

      {!loading && data && selectedUnitId ? (
        <div className="inventory-unit-detail">
          {unitLoading ? (
            <div className="inventory-serial-loading">
              <RefreshCw01 className="loading-icon" />
              Loading unit history
            </div>
          ) : null}
          {unitError ? (
            <p className="ops-error" role="alert">
              {unitError}
            </p>
          ) : null}
          {!unitLoading && selectedUnit ? (
            <>
              <header className="inventory-unit-header">
                <div>
                  <span>
                    {selectedUnitUsesInternalTrackingId
                      ? "Internal tracking ID"
                      : "Serialized unit"}
                  </span>
                  <code>{selectedUnit.serialNumber}</code>
                </div>
                <span
                  className={`inventory-unit-status is-${selectedUnit.status}`}
                >
                  {unitStatus(selectedUnit.status)}
                </span>
              </header>
              <div className="inventory-unit-actions">
                {onMarkDamaged && canMarkDamaged(currentUnit)?<Button onClick={()=>onMarkDamaged(selectedUnit)}>Mark this part damaged</Button>:null}
                <a
                  className="button primary"
                  href={selectedUnit.printUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Printer />
                  Print QR
                </a>
                {selectedUnit.labelBatch?.status === "ready" ? (
                  <a
                    className="button secondary"
                    href={selectedUnit.labelBatch.printUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Printer />
                    Print batch · {selectedUnit.labelBatch.itemCount}
                  </a>
                ) : null}
              </div>
              <dl className="inventory-unit-facts">
                <div>
                  <dt>Location</dt>
                  <dd>{selectedUnit.locationName}</dd>
                </div>
                <div>
                  <dt>Bin / shelf</dt>
                  <dd>{unitBin || partStorageBin || "Not set"}{!unitBin && partStorageBin ? " (part storage)" : ""}</dd>
                </div>
                <div>
                  <dt>Where it is</dt>
                  <dd>{currentWhereabouts}</dd>
                </div>
                <div>
                  <dt>Condition</dt>
                  <dd>
                    {CONDITION_LABELS[
                      custodyDetail?.unit?.conditionCode ||
                        selectedUnit.conditionCode
                    ] || "Not classified"}
                  </dd>
                </div>
                <div>
                  <dt>Availability</dt>
                  <dd>
                    {isAvailableForUse(custodyDetail?.unit || selectedUnit)
                      ? "Available"
                      : "Not available"}
                  </dd>
                </div>
                <div>
                  <dt>Source</dt>
                  <dd>
                    {selectedUnitSource.label}
                    {selectedUnitSource.href ? (
                      <>
                        {" "}
                        ·{" "}
                        <a
                          href={selectedUnitSource.href}
                          aria-label={`Open invoice ${selectedUnitSource.details}`}
                        >
                          {selectedUnitSource.details}
                        </a>
                      </>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>
                    {dateTime(selectedUnit.createdAt)}
                    {selectedUnit.createdBy?.name
                      ? ` by ${selectedUnit.createdBy.name}`
                      : ""}
                  </dd>
                </div>
                {selectedUnit.providerLotExternalId ? (
                  <div>
                    <dt>Provider serial</dt>
                    <dd>{selectedUnit.providerLotExternalId}</dd>
                  </div>
                ) : null}
              </dl>
              {!readOnly && custodyDetail?.capabilities?.route &&
              custodyDetail?.unit?.status === "in_stock" &&
              custodyDetail?.unit?.custodyHolderType ===
                "inventory_location" ? (
                <section
                  className="inventory-unit-timeline"
                  aria-labelledby="inventory-unit-holder-title"
                >
                  <h4 id="inventory-unit-holder-title">Correct bin or shelf</h4>
                  {!correctionOpen ? (
                    <Button
                      type="button"
                      onClick={() => {
                        setCorrectionBin(
                          custodyDetail.unit.custodyBinLocation || "",
                        );
                        setCorrectionOpen(true);
                      }}
                    >
                      Correct holder
                    </Button>
                  ) : (
                    <>
                      <p>
                        This records only the physical bin or shelf. It does not
                        transfer the warehouse or change stock.
                      </p>
                      <label>
                        Bin or shelf
                        <input
                          value={correctionBin}
                          onChange={(event) =>
                            setCorrectionBin(event.target.value)
                          }
                          disabled={correctionSaving || Boolean(pendingCorrection)}
                        />
                      </label>
                      <label>
                        Correction evidence
                        <textarea
                          rows="2"
                          value={correctionEvidence}
                          onChange={(event) =>
                            setCorrectionEvidence(event.target.value)
                          }
                          disabled={correctionSaving || Boolean(pendingCorrection)}
                        />
                      </label>
                      {correctionError ? (
                        <div className="ops-error" role="alert">
                          <p>{correctionError}</p>
                          {pendingCorrection ? (
                            <Button
                              type="button"
                              disabled={correctionSaving}
                              onClick={checkCorrection}
                            >
                              Check saved correction
                            </Button>
                          ) : null}
                          {pendingCorrection && correctionRetryAllowed ? (
                            <Button
                              type="button"
                              variant="primary"
                              disabled={correctionSaving}
                              onClick={correctBin}
                            >
                              Retry saved correction
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="shared-action-row">
                        <Button
                          type="button"
                          variant="primary"
                          disabled={
                            correctionSaving ||
                            Boolean(pendingCorrection) ||
                            !correctionEvidence.trim()
                          }
                          onClick={correctBin}
                        >
                          {correctionSaving ? "Saving…" : "Save correction"}
                        </Button>
                        <Button
                          type="button"
                          disabled={correctionSaving || Boolean(pendingCorrection)}
                          onClick={() => setCorrectionOpen(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </>
                  )}
                </section>
              ) : null}
              <section
                className="inventory-unit-timeline"
                aria-labelledby="inventory-unit-timeline-title"
              >
                <h4 id="inventory-unit-timeline-title">Timeline</h4>
                {unitHistory.length ? (
                  <ol>
                    {unitHistory.map((event) => (
                      <li key={event.id || `${event.type}-${event.at}`}>
                        <span aria-hidden="true" />
                        <div>
                          <strong>{eventLabel(event.type)}</strong>
                          <small>
                            {dateTime(event.at)}
                            {event.actor?.name ? ` · ${event.actor.name}` : ""}
                          </small>
                          {event.context ? (
                            <p>{event.context}</p>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No recorded activity yet.</p>
                )}
              </section>
            </>
          ) : null}
        </div>
      ) : !loading && data ? (
        <>
          <div className="inventory-location-overview">
            <div className="inventory-location-overview-heading">
              <strong>{location.locationName}</strong>
              <span>
                {data.units.length} serialized unit
                {data.units.length === 1 ? "" : "s"}
              </span>
            </div>
            <dl>
              <div>
                <dt>Our stock</dt>
                <dd>
                  {quantity(data.location.localQuantityOnHand)}{" "}
                  {data.part.uomCode}
                </dd>
              </div>
              <div>
                <dt>Available</dt>
                <dd>
                  {quantity(
                    Math.max(
                      data.location.localQuantityOnHand -
                        data.location.localQuantityReserved,
                      0,
                    ),
                  )}{" "}
                  {data.part.uomCode}
                </dd>
              </div>
              <div>
                <dt>Odoo · read-only</dt>
                <dd>
                  {quantity(data.location.odooQuantityOnHand)}{" "}
                  {data.part.uomCode}
                </dd>
              </div>
            </dl>
          </div>

          <div className="inventory-serial-toolbar">
            <strong>Serialized units</strong>
            <div className="inventory-serial-actions">
              {data.printUrl ? (
                <a
                  className="button secondary"
                  href={data.printUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Printer />
                  <span>
                    {data.truncated ? "Print first 500" : "Print all"}
                  </span>
                </a>
              ) : null}
              {!readOnly && showAddAction && data.units.length > 0 &&
              data.canCreateAtLocation &&
              data.canCreateSerializedUnits &&
              !createOpen ? (
                <Button
                  type="button"
                  icon={Plus}
                  onClick={() => onAddStock ? onAddStock() : setCreateOpen(true)}
                >
                  {onAddStock ? "Add stock" : "Add units"}
                </Button>
              ) : null}
              {createdBatch ? (
                <a
                  className="inventory-created-labels"
                  href={createdBatch.printUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Printer />
                  Print new batch · {createdBatch.itemCount}
                </a>
              ) : null}
            </div>
          </div>

          {companyId ? (
            <section
              className="inventory-custody-exact"
              aria-labelledby="inventory-custody-exact-title"
            >
              <div className="inventory-serial-toolbar">
                <strong id="inventory-custody-exact-title">
                  Filter units
                </strong>
                <div className="inventory-serial-filters">
                  <label>
                    <span className="inventory-count-visually-hidden">
                      Condition
                    </span>
                    <Dropdown
                      value={custodyCondition}
                      onChange={(event) => setCustodyCondition(event.target.value)}
                      aria-label="Filter exact units by condition"
                    >
                      <option value="">All conditions</option>
                      {Object.entries(CONDITION_LABELS).map(([value, label]) => (
                        <option value={value} key={value}>
                          {label}
                        </option>
                      ))}
                    </Dropdown>
                  </label>
                  <label>
                    <span className="inventory-count-visually-hidden">
                      State
                    </span>
                    <Dropdown
                      value={custodyUnitState}
                      onChange={(event) => setCustodyUnitState(event.target.value)}
                      aria-label="Filter exact units by state"
                    >
                      <option value="">All states</option>
                      {UNIT_STATE_OPTIONS.map(([value, label]) => (
                        <option value={value} key={value}>
                          {label}
                        </option>
                      ))}
                    </Dropdown>
                  </label>
                </div>
              </div>
            </section>
          ) : null}

          {companyId ? (
            <CheckpointCollection queue={custodyUnits} label="serialized units" pageSize={25} storageKey={custodyKey} ariaLabel={`Serialized units at ${location.locationName}`} getItemKey={(unit) => unit.id}
              renderItems={(entries) => <div className="inventory-serial-list">
                {entries.map(({ item: unit, key, rowProps }) => (
                  <article {...rowProps} key={key}>
                    <button
                      type="button"
                      className="inventory-serial-unit-open"
                      data-unit-id={unit.id}
                      onClick={() => setSelectedUnitId(unit.id)}
                      aria-label={`View ${unit.serialNumber}`}
                    >
                      <span>
                        <span className="inventory-serial-identity">
                          <code>{unit.serialNumber}</code>
                          <span
                            className={`inventory-unit-condition is-${unit.conditionCode || "unknown"}`}
                          >
                            {CONDITION_LABELS[unit.conditionCode] ||
                              "Not classified"}
                          </span>
                        </span>
                        <small>
                          {[
                            unitStatus(unit.status),
                            custodyHolder(unit),
                            isAvailableForUse(unit)
                              ? "Available"
                              : "Not available",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </span>
                      <ChevronRight aria-hidden="true" />
                    </button>
                    <div className="inventory-unit-row-actions">
                      {onMarkDamaged && canMarkDamaged(unit)?<Button aria-label={`Block damaged unit ${unit.serialNumber}`} onClick={()=>onMarkDamaged(unit)}>Block / damaged</Button>:null}
                    <a
                      href={
                        unit.printUrl ||
                        `/api/office/inventory/units/${encodeURIComponent(unit.id)}/label`
                      }
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Print QR label for ${unit.serialNumber}`}
                    >
                      <Printer />
                      <span className="inventory-count-visually-hidden">Print QR</span>
                    </a>
                    </div>
                  </article>
                ))}
              </div>}
            ><div className="inventory-serial-empty"><QrCode01 /><strong>No serialized units match these filters</strong><p>Choose another condition or state to see exact units.</p><Button type="button" onClick={() => { setCustodyCondition(""); setCustodyUnitState(""); }}>Clear filters</Button></div></CheckpointCollection>
          ) : filteredFallbackUnits.length ? (
            <div className="inventory-serial-list" aria-label={`Serialized units at ${location.locationName}`}>
              {filteredFallbackUnits.map((unit) => <article key={unit.id}>
                <button type="button" className="inventory-serial-unit-open" data-unit-id={unit.id} onClick={() => setSelectedUnitId(unit.id)} aria-label={`View ${unit.serialNumber}`}>
                  <span><span className="inventory-serial-identity"><code>{unit.serialNumber}</code><span className={`inventory-unit-condition is-${unit.conditionCode || "unknown"}`}>{CONDITION_LABELS[unit.conditionCode] || "Not classified"}</span></span><small>{[unitStatus(unit.status), custodyHolder(unit), isAvailableForUse(unit) ? "Available" : "Not available"].filter(Boolean).join(" · ")}</small></span><ChevronRight aria-hidden="true" />
                </button>
                <div className="inventory-unit-row-actions">{onMarkDamaged && canMarkDamaged(unit) ? <Button aria-label={`Block damaged unit ${unit.serialNumber}`} onClick={() => onMarkDamaged(unit)}>Block / damaged</Button> : null}<a href={unit.printUrl || `/api/office/inventory/units/${encodeURIComponent(unit.id)}/label`} target="_blank" rel="noreferrer" aria-label={`Print QR label for ${unit.serialNumber}`}><Printer /><span className="inventory-count-visually-hidden">Print QR</span></a></div>
              </article>)}
              {data.truncated ? <p>Showing the first 500 serialized units.</p> : null}
            </div>
          ) : data.units.length ? (
            <div className="inventory-serial-empty">
              <QrCode01 />
              <strong>No serialized units match these filters</strong>
              <p>Choose another condition or state to see exact units.</p>
              <Button
                type="button"
                onClick={() => {
                  setCustodyCondition("");
                  setCustodyUnitState("");
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <div className="inventory-serial-empty">
              <QrCode01 />
              <strong>No serialized children yet</strong>
              <p>Add the physical units currently at this location.</p>
              {!readOnly && showAddAction && data.canCreateAtLocation &&
              data.canCreateSerializedUnits &&
              !createOpen ? (
                <Button
                  type="button"
                  variant="primary"
                  icon={Plus}
                  onClick={() => onAddStock ? onAddStock() : setCreateOpen(true)}
                >
                  {onAddStock ? "Add stock" : "Add units"}
                </Button>
              ) : null}
            </div>
          )}

          {!readOnly && data.canCreateAtLocation &&
          data.canCreateSerializedUnits &&
          createOpen ? (
            <form className="inventory-serial-create" onSubmit={createUnits}>
              <div className="inventory-serial-create-heading">
                <div>
                  <strong>Add units</strong>
                  <p>One serial number and QR label per unit.</p>
                </div>
                <IconButton
                  icon={XClose}
                  onClick={() => setCreateOpen(false)}
                  label="Close add units"
                />
              </div>
              <label>
                <span>Quantity</span>
                <input
                  autoFocus
                  type="number"
                  min="1"
                  max="500"
                  step="1"
                  value={quantityToCreate}
                  onChange={(event) => setQuantityToCreate(event.target.value)}
                  disabled={creating}
                />
              </label>
              <label>
                <span>Condition</span>
                <Dropdown
                  value={intakeCondition}
                  onChange={(event) => setIntakeCondition(event.target.value)}
                  disabled={creating}
                >
                  <option value="new">New</option>
                  <option value="serviceable_used">Reusable used</option>
                  <option value="refurbished">Refurbished</option>
                </Dropdown>
              </label>
              <label>
                <span>Condition evidence (required)</span>
                <textarea
                  rows="2"
                  value={conditionEvidence}
                  onChange={(event) => setConditionEvidence(event.target.value)}
                  placeholder="Inspection, supplier statement, or refurbishment record"
                  disabled={creating}
                />
              </label>
              <label>
                <span>Bin or shelf (optional)</span>
                <input
                  value={intakeBinLocation}
                  onChange={(event) => setIntakeBinLocation(event.target.value)}
                  disabled={creating}
                />
              </label>
              <label className="inventory-serial-confirm">
                <Checkbox
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={creating}
                />
                <span>
                  I confirm these units are physically present at{" "}
                  {location.locationName}.
                </span>
              </label>
              <Button
                type="submit"
                variant="primary"
                icon={Plus}
                disabled={creating || !confirmed || !conditionEvidence.trim()}
              >
                {creating
                  ? "Adding units…"
                  : `Add ${quantityToCreate || 0} unit${Number(quantityToCreate) === 1 ? "" : "s"}`}
              </Button>
            </form>
          ) : !data.canCreateAtLocation ? (
            <p className="inventory-serial-note">
              An assigned Office user or Admin can add units here.
            </p>
          ) : !data.canCreateSerializedUnits ? (
            <p className="inventory-serial-note">
              This unit cannot be serialized individually.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
