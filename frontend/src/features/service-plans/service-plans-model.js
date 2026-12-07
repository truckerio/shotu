import { MAINTENANCE_LABELS } from "../inspections/inspection-maintenance-model.js";

export const SERVICE_PLAN_LABELS = {
  ...MAINTENANCE_LABELS,
  due:"Due now",
  due_soon:"Due soon",
  verification_required:"Repair completed · confirm service",
  resolved:"Resolved",
  cancelled:"Cancelled",
};

export function emptyPlanDraft() {
  return { description:"", trigger:"next_visit", date:"", miles:"", reason:"", presetVersionId:"", baseline:null };
}

export function servicePlanPolicy(draft) {
  if (draft.trigger === "next_visit") return { nextVisit:true };
  if (draft.trigger === "date") return draft.date ? { nextVisit:false, dueDate:draft.date } : null;
  if (draft.miles === "") return null;
  const miles = Number(draft.miles);
  if (!Number.isFinite(miles) || miles < 0 || miles > 99_999_999.9) return null;
  if (draft.trigger === "mileage") return { nextVisit:false, dueMiles:miles };
  if (draft.trigger !== "additional" || miles <= 0 || !draft.baseline) return null;
  if (Math.round((draft.baseline.miles + miles) * 10) / 10 > 99_999_999.9) return null;
  return { nextVisit:false, additionalMiles:miles, baselineMiles:draft.baseline.miles, mileageVersion:draft.baseline.version };
}

export function confirmedServicePlanMileage(mileage) {
  if (mileage?.state !== "fresh" || mileage.miles == null || !mileage.observedAt) return null;
  return { miles:mileage.miles, observedAt:mileage.observedAt, version:mileage.version };
}

export function servicePlanVehiclePath({ assetId, locationId, customerId }) {
  if (!assetId || !locationId) return "";
  const search = new URLSearchParams({ locationId });
  if (customerId) search.set("customerId", customerId);
  return `/api/service-plans/vehicles/${encodeURIComponent(assetId)}?${search}`;
}
