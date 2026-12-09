// Stable identities for reviewed reporting groups. Membership is assigned by
// staff; product descriptions alone never establish that a part is a fluid.
export const PRODUCT_FAMILIES = Object.freeze([
  { id: '9ad20000-0000-4000-8000-000000000001', code: 'def', label: 'DEF fluid', aliases: ['def', 'diesel exhaust fluid'] },
  { id: '9ad20000-0000-4000-8000-000000000002', code: 'engine_oil', label: 'Engine oil', aliases: ['engine oil', 'motor oil'] },
  { id: '9ad20000-0000-4000-8000-000000000003', code: 'coolant', label: 'Coolant', aliases: ['coolant', 'antifreeze'] },
  { id: '9ad20000-0000-4000-8000-000000000004', code: 'fuel_filter', label: 'Fuel filters', aliases: ['fuel filter', 'fuel filters'] },
  { id: '9ad20000-0000-4000-8000-000000000005', code: 'oil_filter', label: 'Oil filters', aliases: ['oil filter', 'oil filters'] },
  { id: '9ad20000-0000-4000-8000-000000000006', code: 'air_filter', label: 'Air filters', aliases: ['air filter', 'air filters'] },
  { id: '9ad20000-0000-4000-8000-000000000007', code: 'tire', label: 'Tires', aliases: ['tire', 'tires', 'tyre', 'tyres'] },
  { id: '9ad20000-0000-4000-8000-000000000008', code: 'brake', label: 'Brake parts', aliases: ['brake', 'brakes', 'brake parts', 'brake components'] },
].map(family => Object.freeze({ ...family, aliases: Object.freeze(family.aliases) })));

export function productFamilyById(id) { return PRODUCT_FAMILIES.find(family => family.id === id) || null; }
export function productFamilyByCode(code) { return PRODUCT_FAMILIES.find(family => family.code === code) || null; }
