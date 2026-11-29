import assert from "node:assert/strict";
import test from "node:test";
import { buildServicePresetPatch, reviewServicePreset } from "./service-preset-application.js";

const manual = { partNo: "FILTER", qty: "2", uomCode: "pc", catalogPartId: "filter", sourcePositionId: "bin" };
const preset = {
  versionId: "version-1",
  label: "Oil service",
  instructions: "Replace engine oil and record the next due mileage.",
  labor: { product: { productId: "labor-1", uomCode: "hr" }, quantity: 1.5 },
  parts: [{ catalogPartId: "filter", partNo: "FILTER", qty: 1, uomCode: "pc", trackingMode: "serialized", presetLineId: "line-1", serializedUnitIds: ["unexpected"], sourcePositionId: "unexpected" }],
};

test("apply preserves manual rows and completion text and creates a planned row without selecting live stock", () => {
  const form = { parts: [manual, { partNo: "" }], workPerformed: "Already diagnosed" };
  const review = reviewServicePreset(form, preset);
  assert.deepEqual(review.duplicateParts, ["FILTER"]);
  assert.equal(buildServicePresetPatch(form, preset, { applicationId: "app-1" }), null);
  const patch = buildServicePresetPatch(form, preset, { applicationId: "app-1", confirmed: true });
  assert.equal(patch.parts[0], manual);
  assert.equal(patch.parts[1].qty, "1");
  assert.equal(patch.parts[1].trackingMode, "serialized");
  assert.equal(patch.parts[1].sourcePositionId, undefined);
  assert.equal(patch.parts[1].serializedUnitIds, undefined);
  assert.equal(patch.parts[1].quoteLineId, "app-1:line-1");
  assert.deepEqual(patch.parts[1].servicePresetSource, { applicationId: "app-1", versionId: "version-1", presetLineId: "line-1" });
  assert.equal(patch.servicePresetApplication.instructions, preset.instructions);
  assert.equal(Object.hasOwn(patch, "workPerformed"), false);
  assert.equal(patch.laborHours, "1.5");
  assert.equal(buildServicePresetPatch({ ...form, ...patch }, preset, { applicationId: "retry", confirmed: true }), null);
});

test("replacement requires confirmation and replaces only rows and unchanged labor owned by the prior application", () => {
  const first = buildServicePresetPatch({}, preset, { applicationId: "first" });
  const form = { ...first, parts: [manual, first.parts[0], { ...first.parts[0], partNo: "Edited identity", servicePresetSource: null }] };
  const replacement = { ...preset, versionId: "version-2", labor: null, parts: [] };
  assert.equal(reviewServicePreset(form, replacement).replacedPartCount, 1);
  assert.equal(buildServicePresetPatch(form, replacement, { applicationId: "next" }), null);
  const next = buildServicePresetPatch(form, replacement, { applicationId: "next", confirmed: true });
  assert.deepEqual(next.parts, [manual, form.parts[2]]);
  assert.equal(next.laborProduct, null);
  assert.equal(next.laborHours, "");
  const editedLabor = buildServicePresetPatch({ ...form, laborHours: "3" }, replacement, { applicationId: "next", confirmed: true });
  assert.equal(Object.hasOwn(editedLabor, "laborHours"), false);
});

test("conflicting manual labor is explicit and the preset cannot silently truncate occupied rows", () => {
  const form = { parts: Array.from({ length: 18 }, () => manual), laborProduct: { productId: "manual" }, laborHours: "2" };
  const review = reviewServicePreset(form, preset);
  assert.equal(review.overCapacity, true);
  assert.equal(review.replacesManualLabor, true);
  assert.equal(buildServicePresetPatch(form, preset, { applicationId: "app", confirmed: true }), null);
  const small = { ...form, parts: [] };
  assert.equal(buildServicePresetPatch(small, preset, { applicationId: "app" }), null);
  assert.equal(buildServicePresetPatch(small, preset, { applicationId: "app", confirmed: true }).laborProduct.productId, "labor-1");
});

test("matching manually entered labor remains manual when the preset is replaced", () => {
  const form = { parts: [], laborProduct: preset.labor.product, laborHours: "1.5" };
  const first = buildServicePresetPatch(form, preset, { applicationId: "first" });
  assert.equal(first.servicePresetApplication.labor, null);
  const next = buildServicePresetPatch({ ...form, ...first }, { ...preset, versionId: "version-2", labor: null }, {
    applicationId: "next", confirmed: true,
  });
  assert.equal(Object.hasOwn(next, "laborHours"), false);
});
