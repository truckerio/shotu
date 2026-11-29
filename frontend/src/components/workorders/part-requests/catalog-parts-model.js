import { normalizeUomCode } from "../../../../../shared/units-of-measure.js";

const MAX_PART_REPAIR_ORDER_LENGTH = 2000;

export function quantityAfterCatalogSelection(quantity, previousUomCode, nextUomCode) {
  if (normalizeUomCode(previousUomCode) !== normalizeUomCode(nextUomCode)) return "";
  return String(quantity ?? "");
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeInventory(raw = {}) {
  const available = numberOrZero(
    raw.available ?? raw.quantityAvailable ?? raw.availableQuantity ?? raw.qtyAvailable,
  );
  return {
    itemId: raw.itemId || raw.inventoryItemId || raw.id || "",
    locationId: raw.locationId || "",
    locationName: raw.locationName || raw.location?.name || "",
    binLocation: raw.binLocation || raw.bin || "",
    available,
    lowStock: raw.lowStock === true || raw.low_stock === true,
    serializationRequired: raw.serializationRequired === true,
    uomCode: normalizeUomCode(raw.uomCode || raw.unit || raw.unitCode),
  };
}

export function normalizeCatalogPart(raw = {}) {
  const inventorySource = Array.isArray(raw.inventory)
    ? raw.inventory.find((item) => numberOrZero(item?.available ?? item?.quantityAvailable) > 0)
      || raw.inventory[0]
      || {}
    : raw.inventory || {};
  const inventory = normalizeInventory(inventorySource);

  return {
    id: raw.id || raw.catalogPartId || "",
    partNumber: String(raw.partNumber || raw.normalizedPartNumber || raw.sku || ""),
    manufacturer: String(raw.manufacturer || raw.brand || ""),
    ...(raw.confirmedFit === true ? { confirmedFit: true } : {}),
    ...(raw.previouslyUsed === true ? { previouslyUsed: true } : {}),
    description: String(raw.description || raw.name || ""),
    category: String(raw.category || ""),
    barcode: String(raw.barcode || ""),
    uomCode: normalizeUomCode(
      raw.canonicalUomCode || raw.uomCode || raw.unit || raw.unitCode
      || inventorySource.uomCode || inventorySource.unit || inventorySource.unitCode,
    ),
    trackingMode: ["quantity", "serialized", "measured_bulk", "no_stock"].includes(raw.trackingMode) ? raw.trackingMode : "",
    decimalScale: Number.isInteger(Number(raw.decimalScale ?? raw.decimal_scale))
      ? Number(raw.decimalScale ?? raw.decimal_scale)
      : 0,
    version: Number(raw.version || 1),
    providerManaged: raw.providerManaged === true,
    referenceNumbers: Array.isArray(raw.referenceNumbers) ? raw.referenceNumbers.map(String) : [],
    editableFields: Array.isArray(raw.editableFields) ? raw.editableFields.map(String) : [],
    repairOrder: String(raw.repairOrder || raw.repairOrderTemplate || ""),
    source: String(raw.source || "company_catalog"),
    matchType: String(raw.matchType || ""),
    inventory,
  };
}

export function normalizeCatalogResponse(payload = {}) {
  const source = Array.isArray(payload) ? payload : payload.items || payload.results || [];
  const items = source.map(normalizeCatalogPart).filter((item) => item.id && item.partNumber);
  return {
    catalogAvailable: payload.catalogAvailable !== false && payload.catalogEmpty !== true,
    items,
  };
}

export function catalogPartDetails(part, localeText = null, purpose = "issue") {
  return [part.manufacturer, part.description].filter(Boolean).join(" · ")
    || (localeText
      ? localeText(purpose === "master_match" ? "parts.masterCatalogPart" : "parts.ourInventoryPart")
      : purpose === "master_match" ? "Master catalog part" : "Our inventory part");
}

export function repairOrderAfterCatalogSelection(currentRepairOrder, catalogPart = {}, previousPartId = null) {
  const current = String(currentRepairOrder || "");
  if (current.trim() || (previousPartId && String(previousPartId) === String(catalogPart.id || catalogPart.productId))) return current;
  return String(catalogPart.description || "").trim().slice(0, MAX_PART_REPAIR_ORDER_LENGTH);
}

export function catalogInventoryText(part, localeText = null, formatNumber = String) {
  if (part.trackingMode === "no_stock") return "No stock tracking";
  const inventory = part.inventory;
  if (!inventory?.available) {
    return localeText
      ? `${localeText("parts.catalogMatch")} · ${localeText("parts.noAvailableAtLocation")}`
      : "Catalog match · No available stock at this location";
  }
  const location = inventory.locationName
    ? ` ${localeText ? localeText("parts.at") : "at"} ${inventory.locationName}`
    : "";
  const bin = inventory.binLocation
    ? ` · ${localeText ? localeText("parts.bin") : "Bin"} ${inventory.binLocation}`
    : "";
  return `${formatNumber(inventory.available)} ${inventory.uomCode || part.uomCode} ${localeText ? localeText("parts.available") : "available"}${location}${bin}`;
}

export function catalogAvailabilityText(part, formatNumber = String) {
  if (part.trackingMode === "no_stock") return "No stock tracking";
  const inventory = part.inventory || {};
  return `${formatNumber(numberOrZero(inventory.available))} ${inventory.uomCode || part.uomCode}`;
}

export function catalogInventoryIsLow(part) {
  if (part.trackingMode === "no_stock") return false;
  const inventory = part.inventory || {};
  return inventory.lowStock === true || numberOrZero(inventory.available) <= 0;
}

export function catalogInventoryContextText(part) {
  if (part.trackingMode === "no_stock") return "";
  const inventory = part.inventory || {};
  return inventory.binLocation || "";
}
