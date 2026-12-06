export const APPLICATION_OWNED_STOCK_RECEIPT_PROVIDERS = Object.freeze([
  "local",
  "local_count",
  "local_serialization",
  "local_direct",
]);

export const APPLICATION_OWNED_INVENTORY_PROVIDERS = Object.freeze([
  ...APPLICATION_OWNED_STOCK_RECEIPT_PROVIDERS,
  // A present-day observation source for an installed legacy item. It is
  // application-owned but deliberately carries no historic invoice claim.
  "legacy_tracking",
]);

const APPLICATION_OWNED_PROVIDER_SET = new Set(APPLICATION_OWNED_INVENTORY_PROVIDERS);

export function isApplicationOwnedInventoryProvider(provider) {
  return APPLICATION_OWNED_PROVIDER_SET.has(String(provider || "").trim().toLowerCase());
}
