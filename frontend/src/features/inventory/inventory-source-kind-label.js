const sourceKindLabels = {
  receipt: "Receipt batch",
  stock_task: "Transferred stock",
  reuse_return: "Returned part",
  position_count: "Count adjustment",
};

export function inventorySourceKindLabel(sourceKind, legacyLabel = "Legacy stock") {
  return sourceKindLabels[sourceKind] || legacyLabel;
}

export function inventorySourceReferenceLabel({ receiptReference, sourceKind, legacyLabel }) {
  return receiptReference || inventorySourceKindLabel(sourceKind, legacyLabel);
}
