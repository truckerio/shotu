function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function publicHistoricalInvoice(snapshot) {
  const document = snapshot?.document || {};
  return {
    schemaVersion: snapshot?.schemaVersion,
    document: {
      type: document.type,
      number: document.number,
      revision: document.revision,
      state: document.state,
      issuedAt: document.issuedAt,
      expiresAt: document.expiresAt,
    },
    shop: snapshot?.shop,
    customer: snapshot?.customer,
    unit: snapshot?.unit ? {
      label: snapshot.unit.label,
      vin: snapshot.unit.vin,
      make: snapshot.unit.make,
      model: snapshot.unit.model,
      year: snapshot.unit.year,
    } : null,
    concern: snapshot?.concern,
    repairDescription: snapshot?.repairDescription,
    lines: (Array.isArray(snapshot?.lines) ? snapshot.lines : []).map((line, index) => ({
      id: `line-${index + 1}`,
      type: line.type,
      description: line.description,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice: line.unitPrice,
      taxCategory: line.taxCategory,
      taxTreatment: line.taxTreatment,
      ...(line.sourceTotal == null ? {} : { sourceTotal: line.sourceTotal }),
      gross: line.gross,
      lineDiscount: line.lineDiscount,
      documentDiscountAllocation: line.documentDiscountAllocation,
      net: line.net,
      tax: line.tax,
      total: line.total,
      taxComponents: line.taxComponents,
    })),
    totals: snapshot?.totals,
    pricingStatus: snapshot?.pricingStatus || "priced",
    basis: snapshot?.basis,
    terms: snapshot?.terms,
    authorizationText: snapshot?.authorizationText,
    warrantyText: snapshot?.warrantyText,
    footer: snapshot?.footer,
    response: { status: "not_applicable", respondedAt: null, customerName: null },
  };
}

export function publicHistoryEntry(row) {
  const invoice = row.invoice_revision_id ? publicHistoricalInvoice(row.invoice_snapshot) : null;
  const lines = invoice?.lines || [];
  const laborTypes = new Set(["labor"]);
  const partTypes = new Set(["part", "shop_supply", "core_charge"]);
  return {
    serviceId: row.id,
    completedAt: row.closed_at,
    recordedMileage: row.mileage_value == null ? null : {
      value: String(row.mileage_value),
      unit: "mi",
      recordedAt: row.mileage_recorded_at || null,
    },
    description: text(invoice?.repairDescription, "Completed service"),
    parts: lines.filter((line) => partTypes.has(line.type)).map((line) => ({
      description: text(line.description, "Part"),
      quantity: line.quantity == null ? null : String(line.quantity),
      unit: text(line.unit, "ea"),
    })),
    labor: lines.filter((line) => laborTypes.has(line.type)).map((line) => ({
      description: text(line.description, "Labor"),
      quantity: line.quantity == null ? null : String(line.quantity),
      unit: text(line.unit, "hr"),
    })),
    invoice: row.invoice_revision_id ? {
      revisionId: row.invoice_revision_id,
      number: row.document_number,
      issuedAt: row.invoice_issued_at,
      viewHref: `/api/customer-repair/portal/truck-report/documents/${row.invoice_revision_id}`,
      downloadHref: `/api/customer-repair/portal/truck-report/documents/${row.invoice_revision_id}/export`,
    } : null,
  };
}
