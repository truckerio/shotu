export function customerDocumentMoney(value, currency = "USD") {
  if (value === null || value === undefined || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(amount);
}

function scaledDisplayDecimal(value, scale) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match || (match[2] || "").length > scale) return null;
  return BigInt(match[1]) * 10n ** BigInt(scale) + BigInt((match[2] || "").padEnd(scale, "0"));
}

export function customerDocumentUnitPrice(line, currency = "USD") {
  if (line.unitPrice === null || line.unitPrice === undefined || line.unitPrice === "") return "—";
  const value = Number(line.unitPrice);
  if (!Number.isFinite(value)) return "—";
  const label = new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 4 }).format(value);
  const quantity = scaledDisplayDecimal(line.quantity, 3);
  const unitPrice = scaledDisplayDecimal(line.unitPrice, 4);
  const sourceTotal = scaledDisplayDecimal(line.sourceTotal, 4);
  const average = quantity !== null && unitPrice !== null && sourceTotal !== null
    && (quantity * unitPrice + 500n) / 1000n !== sourceTotal;
  return average ? `Avg. ${label}` : label;
}

export function customerDocumentProjection(value = {}) {
  const document = value.document && typeof value.document === "object" ? value.document : value;
  const totals = value.totals && typeof value.totals === "object" ? value.totals : value;
  const lines = Array.isArray(value.lines) ? value.lines.map((line, index) => ({
    id: line.id || `line-${index + 1}`,
    description: String(line.description || "Repair item"),
    ...(line.kind || line.lineType || line.type ? { kind: line.kind || line.lineType || line.type } : {}),
    quantity: line.quantity ?? "",
    unit: line.unit || "",
    unitPrice: line.unitPrice ?? null,
    ...(line.sourceTotal == null ? {} : { sourceTotal: line.sourceTotal }),
    // Subtotal sums gross. Keep the final amount for revision comparisons.
    ...(line.gross == null ? {} : { gross: line.gross }),
    amount: line.total ?? line.amount ?? null,
    change: line.change || "unchanged",
  })) : [];
  return {
    type: document.type === "invoice" ? "invoice" : "estimate",
    number: String(document.number || "Draft"),
    revision: document.revision
      ? (String(document.revision).startsWith("R") ? String(document.revision) : `R${document.revision}`)
      : "",
    status: String(document.state || document.status || "draft"),
    currency: totals.currency || value.currency || "USD",
    issuedAt: document.issuedAt || "",
    expiresAt: document.expiresAt || "",
    shop: { ...(value.shop || {}), name: value.shop?.tradeName || value.shop?.legalName || value.shop?.name || "" },
    customer: value.customer || {},
    unit: { ...(value.unit || {}), name: value.unit?.label || value.unit?.name || "", detail: value.unit?.detail || [value.unit?.year, value.unit?.make, value.unit?.model].filter(Boolean).join(" ") },
    concern: String(value.concern || ""), lines,
    subtotal: totals.subtotal ?? null, discount: totals.discountTotal ?? totals.discount ?? null, tax: totals.tax ?? null,
    total: totals.total ?? null, terms: String(value.terms || ""),
    authorizationText: String(value.authorizationText || ""),
    warrantyText: String(value.warrantyText || ""), footer: String(value.footer || ""),
    financialFingerprint: String(value.financialFingerprint || ""),
    documentId: String(document.id || document.documentId || ""),
    revisionId: String(document.revisionId || ""),
    response: value.response && typeof value.response === "object" ? {
      status: String(value.response.status || "pending"),
      respondedAt: value.response.respondedAt || "",
      customerName: value.response.customerName || "",
    } : { status: "pending", respondedAt: "", customerName: "" },
    eligibility: value.eligibility && typeof value.eligibility === "object" ? {
      canRespond: value.eligibility.canRespond === true,
      canActivate: value.eligibility.canActivate === true,
    } : { canRespond: false, canActivate: false },
    relatedEstimate: value.relatedEstimate || null,
    authorization: value.authorization || null,
    source: value.source || "server",
  };
}

export function revisionDifference(previous = {}, proposed = {}) {
  const before = new Map((previous.lines || []).map((line) => [line.id, line]));
  const after = new Map((proposed.lines || []).map((line) => [line.id, line]));
  return [...new Set([...before.keys(), ...after.keys()])].map((id) => {
    const left = before.get(id); const right = after.get(id);
    const changed = !left || !right || left.amount !== right.amount || left.quantity !== right.quantity || left.description !== right.description;
    return { id, before: left || null, after: right || null, changed };
  }).filter((entry) => entry.changed);
}
