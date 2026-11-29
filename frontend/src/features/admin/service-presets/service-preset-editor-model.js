import { normalizeQuantity } from "../../../../../shared/units-of-measure.js";
import { SERVICE_PRESET_PART_LIMIT } from "../../../../../shared/service-preset-application.js";

export function emptyServicePreset() {
  return { schemaVersion: 1, label: "", instructions: "", unitType: null, variant: "", locationId: null, labor: null, parts: [] };
}

export function servicePresetEditorValues(version) {
  if (!version) return emptyServicePreset();
  const { definition, catalogLabels } = version;
  const partLabels = new Map((catalogLabels?.parts || []).map((part) => [part.id, part.partNumber]));
  return {
    ...definition,
    labor: definition.labor ? {
      ...definition.labor,
      product: catalogLabels?.labor || { productId: definition.labor.productId, name: "Selected labor product" },
    } : null,
    parts: definition.parts.map((part) => ({ ...part, partNumber: partLabels.get(part.id) || "" })),
  };
}

function validQuantity(quantity, uomCode) {
  const normalized = normalizeQuantity(quantity, uomCode);
  return normalized && Number(normalized) === Number(quantity);
}

export function servicePresetEditorDefinition(values) {
  const label = values.label.trim();
  if (!label) throw new Error("Enter a preset name.");
  if (values.parts.length > SERVICE_PRESET_PART_LIMIT) throw new Error(`Use up to ${SERVICE_PRESET_PART_LIMIT} parts.`);
  if (values.labor && (!values.labor.productId || !validQuantity(values.labor.quantity, values.labor.product?.uomCode || "hr"))) {
    throw new Error("Select a labor product and enter a valid quantity.");
  }
  return {
    schemaVersion: 1,
    label,
    instructions: values.instructions.trim(),
    unitType: values.unitType || null,
    variant: values.variant.trim(),
    locationId: values.locationId || null,
    labor: values.labor ? { productId: values.labor.productId, quantity: Number(values.labor.quantity) } : null,
    parts: values.parts.map(({ id, catalogPartId, quantity, uomCode }, index) => {
      if (!catalogPartId || !validQuantity(quantity, uomCode)) throw new Error(`Select a catalog part and enter a valid quantity on row ${index + 1}.`);
      return { id, catalogPartId, quantity: Number(quantity), uomCode };
    }),
  };
}
