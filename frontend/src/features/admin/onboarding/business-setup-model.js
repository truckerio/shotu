export const BUSINESS_MODES = [
  { id: "fleet_only", label: "Our own fleet" },
  { id: "customer_repairs", label: "Outside customers" },
  { id: "both", label: "Both" },
];

export function setupDraft(data) {
  return {
    operatingMode: data.setup?.operatingMode || "",
    shopIdentity: { legalName: "", address: "", phone: "", email: "", ...(data.setup?.shopIdentity || data.defaults) },
  };
}

export function usesCustomerBilling(mode) {
  return mode === "customer_repairs" || mode === "both";
}

export function businessSetupUrl(companyId = "", locationId = "") {
  const params = new URLSearchParams({ adminView: "settings", settingsTab: "business" });
  if (companyId) params.set("commercialCompany", companyId);
  if (locationId) params.set("commercialLocation", locationId);
  return `/?${params}`;
}

export function canBill(shop) {
  return shop.taxSetup?.status === "ready" && !shop.taxSetup.testMode &&
    !(shop.saved?.scope === "location" && shop.taxSetup.version && shop.taxSetup.defaultTransactionContext !== "ordinary_retail_repair");
}
export function taxSelected(shop) {
  return canBill(shop) || (!!shop.saved?.profileVersionId && shop.taxSetup?.reason === "commercial_profile_required" &&
    shop.taxSetup.defaultTransactionContext !== "review_required");
}
export function shopProgress(shops, preferences) {
  const total = shops.length;
  const addressed = shops.filter(s => s.address?.trim()).length;
  const ready = shops.filter(canBill).length;
  const taxed = shops.filter(taxSelected).length;
  const complete = total > 0 && ready === total;
  const next = !total || addressed < total ? "shops" : taxed < total ? "taxes"
    : !preferences ? "preferences" : !complete ? "documents" : "review";
  return { total, addressed, ready, taxed, complete, next };
}
