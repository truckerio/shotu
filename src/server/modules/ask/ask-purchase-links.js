// Use the receipt lines already scoped by the report. Never match by supplier or date.
export async function purchaseDocuments(rows, scope, context, dependencies) {
  const orders = new Map();
  for (const row of rows) {
    const {purchase_order_id:id, order_number:number, location_id:locationId} = row;
    if (!id || !number || !scope.locationIds.includes(locationId) || !(Number(row.usable_quantity)>0)) continue;
    orders.set(id, {id, number, locationId});
  }
  if (!orders.size) return {};
  const {purchaseInvoiceLinks, purchaseOrderHref} = await import('./ask-record-sources.js');
  const purchaseOrders = [...orders.values()];
  const invoices = await purchaseInvoiceLinks(purchaseOrders, scope, context, dependencies);
  for (const order of purchaseOrders) {
    order.href = purchaseOrderHref(order,scope);
    order.invoiceLinks = invoices.get(order.id) || [];
  }
  return {purchaseOrders};
}

export function combinePurchaseOrders(reports) {
  const unique = new Map();
  for (const report of reports) {
    for (const order of report.purchaseOrders || []) unique.set(order.id,order);
  }
  return {
    ...(unique.size ? {purchaseOrders:[...unique.values()]} : {}),
  };
}
