import { customerDocumentProjection } from "../../customer-documents/customer-document-model.js";

export function automaticBinding(shop) {
  if (!shop || shop.saved?.scope !== "location" || shop.saved.mode !== "automatic") return null;
  const setup = shop.taxSetup;
  if (setup?.mode !== "automatic" || !setup.version || !shop.saved.profileVersionId ||
      (setup.status !== "ready" && setup.reason !== "commercial_profile_required")) return null;
  return { id: shop.saved.profileVersionId, version: setup.version };
}

export function sampleDocument(draft, type, locationId, preferences = {}) {
  const invoice = type === "invoice";
  const price = preferences?.locationLaborRates?.[locationId] || preferences?.laborRate;
  const hourly = /^\d{1,7}(\.\d{1,2})?$/.test(price) && Number(price) > 0 ? Number(price) : 150;
  const currency = /^[A-Z]{3}$/.test(draft.currency) ? draft.currency : "USD";
  const digits = Math.min(12, Math.max(4, Number(invoice ? draft.invoiceDigits : draft.estimateDigits) || 6));
  const number = (invoice ? draft.invoicePrefix : draft.estimatePrefix) + "1001".padStart(digits, "0");
  return customerDocumentProjection({
    document: { type, number, state: "sample" },
    shop: { logoUrl:draft.logoUrl, legalName: draft.legalName || "Your shop", tradeName: draft.tradeName, address: draft.address, phone: draft.phone, email: draft.email },
    customer: { name: "Sample Fleet" }, unit: { label: "Truck 101", detail: "2023 Freightliner Cascadia" },
    lines: [
      { kind: "part", description: "Brake chamber", quantity: "1", unit: "ea", unitPrice: "250", amount: "250" },
      { kind: "labor", description: "Replace brake chamber", quantity: "1", unit: "hr", unitPrice: hourly, amount: hourly },
    ],
    // Sample items have no verified source classification. Leave tax and final total blank.
    totals: { currency, subtotal: (250 + hourly).toFixed(2), tax: null, total: null },
    terms: invoice ? draft.invoiceTerms : draft.estimateTerms, authorizationText: draft.authorizationText,
    warrantyText: draft.warrantyTerms, footer: draft.footerTerms,
  });
}
