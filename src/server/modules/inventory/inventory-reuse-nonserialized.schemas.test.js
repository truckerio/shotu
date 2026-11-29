import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { reuseLegacyTrackSchema } from "./inventory-reuse.schemas.js";
import { commandInventoryReuse } from "./inventory-reuse.service.js";

const valid = () => ({companyId:randomUUID(),locationId:randomUUID(),assetId:randomUUID(),catalogPartId:randomUUID(),idempotencyKey:"takeoff-schema-key",reason:"Physical take-off",ownership:"company",ownershipEvidence:"Fleet-owned"});

test("take-off quantity accepts finite three-decimal canonical values only", () => {
  assert.equal(reuseLegacyTrackSchema.parse({...valid(),quantity:0.625}).quantity,0.625);
  for (const quantity of [0,0.0001,Infinity,NaN]) assert.equal(reuseLegacyTrackSchema.safeParse({...valid(),quantity}).success,false);
});

test("legacy-track service forwards measured quantity only after tenant and location authorization", async () => {
  const payload={...valid(),quantity:0.625};
  const context={actor:{id:randomUUID(),role:"office"},companyIds:new Set([payload.companyId]),locationIds:new Set([payload.locationId])};
  const captured=await commandInventoryReuse("legacy_track",null,payload,context,{authorizeProduct:async()=>{},mutate:async(input)=>input});
  assert.equal(captured.quantity,0.625);
  assert.equal(captured.capability,"remove");
  await assert.rejects(commandInventoryReuse("legacy_track",null,{...payload,companyId:randomUUID()},context,{authorizeProduct:async()=>{},mutate:async()=>{throw new Error("must not mutate");}}));
});
