const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function recordSourceNavigation(target) {
  if (!target || !uuid.test(target.id || '') || !uuid.test(target.companyId || '')) return null;
  if (target.kind === 'invoice') return { revisionId: target.id };
  if (target.kind === 'odoo_service_order' && (uuid.test(target.assetId || '') || (target.archive===true && target.assetId===null))) {
    return { serviceOrder: { kind: target.kind, id: target.id, companyId: target.companyId, assetId: target.assetId } };
  }
  const params = new URLSearchParams({ companyId: target.companyId });
  if (target.kind === 'customer') {
    params.set('view', 'customers'); params.set('customerId', target.id);
  } else if (target.kind === 'vehicle') {
    params.set('view', 'units'); params.set('adminView', 'units'); params.set('unitId', target.id);
  } else if (target.kind === 'part' && uuid.test(target.locationId || '')) {
    params.set('view', 'inventory'); params.set('adminView', 'inventory'); params.set('inventorySection', 'stock');
    params.set('partId', target.id); params.set('taskLocation', target.locationId);
  } else return null;
  return { href: `/?${params}` };
}

export function findServiceOrderSource(result, identity) {
  const sources = [
    ...(result?.sources || []),
    ...(result?.report?.sources || []),
    ...(result?.report?.recordLinks || []),
    ...(result?.report?.tables || []).flatMap(table => table.rows || []),
  ];
  return sources.map(source => source.target).find(target =>
    target?.kind === identity.kind && target.id === identity.id
    && target.companyId === identity.companyId && target.assetId === identity.assetId);
}

export function linkedDirectoryRecord(search, key) {
  const params = new URLSearchParams(search);
  const id = params.get(key), companyId = params.get('companyId');
  return uuid.test(id || '') && uuid.test(companyId || '') ? { id, companyId } : null;
}
