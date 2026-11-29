import assert from "node:assert/strict";
import test from "node:test";
import { projectProtectedWorkorderDetail, workorderInputModules } from "./workorder-module-projection.js";

test("hidden module data is absent from both compatibility and module payloads", () => {
  const projected = projectProtectedWorkorderDetail({
    workorder: {
      id: "wo-1", companyId: "company-1", serial: "WO-1", status: "open",
      concern: "secret concern", diagnosis: "secret diagnosis", asset: { unitNo: "T1" },
      formData: { unitNo: "T1", mechanicConcern: "secret concern", parts: [{ partNo: "P1" }] },
      odooStatus: "not_entered",
    },
    messages: [{ id: "m1", body: "secret chat" }],
    timeline: [{ id: "t1" }],
    partRequests: [{ id: "p1" }],
    allowedActions: { sendMessage: true, saveNotes: true, update: true },
    activeAttention: [{ reason: "office_help", details: { note: "secret" } }, { reason: "overdue" }],
  }, {
    unit: { access: "read", source: "default" },
    concern: { access: "hidden", source: "user" },
    diagnosisRepair: { access: "hidden", source: "user" },
    parts: { access: "hidden", source: "user" },
    chat: { access: "hidden", source: "user" },
    activity: { access: "read", source: "default" },
    odoo: { access: "hidden", source: "default" },
  });

  assert.equal(projected.workorder.asset.unitNo, "T1");
  assert.equal(projected.workorder.formData.unitNo, "T1");
  assert.equal("concern" in projected.workorder, false);
  assert.equal("diagnosis" in projected.workorder, false);
  assert.equal("parts" in projected.workorder.formData, false);
  assert.equal("messages" in projected, false);
  assert.equal("partRequests" in projected, false);
  assert.equal("odooStatus" in projected.workorder, false);
  assert.equal("concern" in projected.modules, false);
  assert.deepEqual(projected.timeline, [{ id: "t1" }]);
  assert.deepEqual(projected.allowedActions, { sendMessage: false, saveNotes: false, update: false });
  assert.deepEqual(projected.activeAttention, [{ reason: "overdue" }]);
});

test("input ownership decomposes broad updates into touched modules", () => {
  assert.deepEqual(workorderInputModules({
    assetId: null,
    officeNotes: "call customer",
    formData: { workStartDate: "2026-08-08", parts: [], laborHours: "2.5" },
  }).sort(), ["concern", "diagnosisRepair", "parts", "schedule", "unit"]);
  assert.deepEqual(workorderInputModules({ concern: "inspect", formData: {} }, { create: true }), ["concern"]);
});

test("Concern save action follows Concern policy independently of Diagnosis", () => {
  const detail = {
    workorder: { id: "wo-1", companyId: "company-1", concern: "Inspect brakes", formData: { mechanicConcern: "Inspect brakes" } },
    allowedActions: { saveConcern: true, saveNotes: true },
  };
  const writable = projectProtectedWorkorderDetail(detail, {
    concern: { access: "write" }, diagnosisRepair: { access: "hidden" },
  });
  assert.equal(writable.allowedActions.saveConcern, true);
  assert.equal(writable.allowedActions.saveNotes, false);
  assert.equal(writable.workorder.concern, "Inspect brakes");
  const readOnly = projectProtectedWorkorderDetail(detail, {
    concern: { access: "read" }, diagnosisRepair: { access: "write" },
  });
  assert.equal(readOnly.allowedActions.saveConcern, false);
  assert.equal(readOnly.allowedActions.saveNotes, true);
});

test("labor belongs to diagnosis and repair while actual rows belong to Parts", () => {
  const projected = projectProtectedWorkorderDetail({
    workorder: {
      id: "wo-1",
      companyId: "company-1",
      serial: "WO-1",
      status: "in_progress",
      formData: {
        laborHours: "2.5",
        laborProduct: { externalId: "91", code: "LAB200", name: "Shop labor", uomCode: "hr" },
        parts: [{ partNo: "P1", qty: "1", uomCode: "ea", repairOrder: "Installed" }],
      },
    },
    installedSerializedParts: [{ catalogPartId: "catalog-1", partNumber: "P2", quantity: 1, uomCode: "ea" }],
  }, {
    diagnosisRepair: { access: "write", source: "default" },
    parts: { access: "write", source: "default" },
  });

  assert.equal(projected.workorder.formData.laborHours, "2.5");
  assert.equal(projected.modules.diagnosisRepair.data.formData.laborHours, "2.5");
  assert.equal(projected.modules.diagnosisRepair.data.formData.laborProduct.code, "LAB200");
  assert.equal(Object.hasOwn(projected.modules.parts.data.formData, "laborHours"), false);
  assert.deepEqual(projected.modules.parts.data.installedSerializedParts, [
    { catalogPartId: "catalog-1", partNumber: "P2", quantity: 1, uomCode: "ea" },
  ]);
});

test("customer-document adjustment intent is projected only to permitted Office and Admin viewers", () => {
  const customerDocumentAdjustments = {
    lineDiscounts: [],
    documentDiscount: { kind: "percentage", value: "5", reason: "Fleet discount" },
    overrideReasons: [],
  };
  const detail = {
    workorder: {
      id: "wo-financial",
      companyId: "company-1",
      formData: {
        mechanicConcern: "Inspect brakes",
        customerDocumentAdjustments,
        laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts", repairTaxConfirmed: true,
        customerDocumentAdjustmentBaseRevisionId: "22222222-2222-4222-8222-222222222222",
      },
    },
  };
  const decisions = { concern: { access: "read", source: "default" } };

  for (const viewerRole of ["office", "admin"]) {
    const projected = projectProtectedWorkorderDetail(detail, decisions, {
      viewerRole,
      canReadCustomerFinancials: true,
      canWriteCustomerFinancials: viewerRole === "admin",
    });
    assert.equal(projected.workorder.formData.laborTaxKind, "ordinary_repair");
    assert.equal(projected.workorder.formData.partsTaxKind, "replacement_parts");
    assert.equal(projected.workorder.formData.repairTaxConfirmed, true);
    assert.deepEqual(projected.workorder.formData.customerDocumentAdjustments, customerDocumentAdjustments);
    assert.equal(
      projected.workorder.formData.customerDocumentAdjustmentBaseRevisionId,
      "22222222-2222-4222-8222-222222222222",
    );
    assert.deepEqual(projected.customerDocumentAccess, {
      canRead: true,
      canWrite: viewerRole === "admin",
    });
  }

  for (const options of [
    { viewerRole: "office", canReadCustomerFinancials: false },
    { viewerRole: "mechanic", canReadCustomerFinancials: true },
    { viewerRole: "surveillance", canReadCustomerFinancials: true },
  ]) {
    const projected = projectProtectedWorkorderDetail(detail, decisions, options);
    assert.equal(Object.hasOwn(projected.workorder.formData, "laborTaxKind"), false);
    assert.equal(Object.hasOwn(projected.workorder.formData, "partsTaxKind"), false);
    assert.equal(Object.hasOwn(projected.workorder.formData, "repairTaxConfirmed"), false);
    assert.equal(Object.hasOwn(projected.workorder.formData, "customerDocumentAdjustments"), false);
    assert.equal(Object.hasOwn(projected.workorder.formData, "customerDocumentAdjustmentBaseRevisionId"), false);
    if (["office", "admin"].includes(options.viewerRole)) {
      assert.deepEqual(projected.customerDocumentAccess, { canRead: false, canWrite: false });
    } else {
      assert.equal(Object.hasOwn(projected, "customerDocumentAccess"), false);
    }
  }
});

test("parts planning action follows the same Parts module visibility boundary", () => {
  const detail = {
    workorder: { id: "wo-1", companyId: "company-1", formData: {} },
    allowedActions: { addApprovedParts: true, planParts: true },
  };
  const writable = projectProtectedWorkorderDetail(detail, { parts: { access: "write", source: "default" } });
  const hidden = projectProtectedWorkorderDetail(detail, { parts: { access: "hidden", source: "user" } });
  assert.deepEqual(writable.allowedActions, { addApprovedParts: true, planParts: true });
  assert.deepEqual(hidden.allowedActions, { addApprovedParts: false, planParts: false });
});

test("Parts View and Diagnosis Edit expose labor editing without actual-part mutation", () => {
  const projected = projectProtectedWorkorderDetail({
    workorder: {
      id: "wo-labor",
      companyId: "company-1",
      formData: { laborHours: "1.5", parts: [{ partNo: "LOCKED", qty: "1", uomCode: "ea" }] },
    },
    allowedActions: { saveNotes: true, recordUsedParts: true, requestParts: true },
  }, {
    diagnosisRepair: { access: "write", source: "location" },
    parts: { access: "read", source: "location" },
  });

  assert.equal(projected.allowedActions.saveNotes, true);
  assert.equal(projected.allowedActions.recordUsedParts, false);
  assert.equal(projected.allowedActions.requestParts, true);
  assert.equal(projected.workorder.formData.laborHours, "1.5");
  assert.equal(projected.workorder.formData.parts[0].partNo, "LOCKED");
});

test("installed serialized summaries stay hidden when Parts is hidden", () => {
  const projected = projectProtectedWorkorderDetail({
    workorder: { id: "wo-1", companyId: "company-1", formData: {} },
    installedSerializedParts: [{ catalogPartId: "catalog-1", partNumber: "SECRET", quantity: 1, uomCode: "ea" }],
  }, {
    parts: { access: "hidden", source: "user" },
    preview: { access: "read", source: "default" },
  });
  assert.equal(JSON.stringify(projected).includes("SECRET"), false);
});

test("mechanic parts projection exposes only local operational availability and safe request fields", () => {
  const projected = projectProtectedWorkorderDetail({
    user: { id: "mechanic-1", role: "mechanic" },
    workorder: {
      id: "wo-1",
      companyId: "company-1",
      locationId: "location-1",
      serial: "WO-1",
      status: "in_progress",
      formData: {},
    },
    partRequests: [{
      id: "request-1",
      workorderId: "wo-1",
      catalogPartId: "catalog-1",
      requestedByUserId: "mechanic-1",
      requestedByName: "Mechanic One",
      rawQuery: "LF9009 oil filter",
      partNumber: "LF9009",
      manufacturer: "Fleetguard",
      description: "Oil filter",
      category: "filter",
      quantity: 1,
      uomCode: "ea",
      repairOrder: "Replace filter",
      approvalStatus: "approved",
      fitmentStatus: "confirmed",
      fitmentNotes: "Confirmed for unit",
      usageStatus: "not_issued",
      approvedByName: "Office One",
      approvedAt: "2026-08-26T20:00:00.000Z",
      decisionReason: "Approved",
      sourceChatMessageId: "chat-1",
      sourceAttachmentId: "attachment-1",
      rawContext: { internalPrompt: "private" },
      allocations: [{
        id: "allocation-1",
        sourceType: "purchase",
        status: "ordered",
        quantity: 1,
        uomCode: "ea",
        locationId: "location-2",
        vendor: "Private Vendor",
        sourceReference: "PO-100",
        unitPrice: 42.5,
        quoteUrl: "https://vendor.example/quote",
      }],
      inventory: [{
        id: "local-item",
        locationId: "location-1",
        locationName: "Workorder Yard",
        quantityOnHand: 8,
        quantityReserved: 3,
        quantityAvailable: 5,
        uomCode: "ea",
        binLocation: "A-12",
        updatedAt: "2026-08-26T19:00:00.000Z",
      }, {
        id: "remote-item",
        locationId: "location-2",
        locationName: "Remote Yard",
        quantityOnHand: 20,
        quantityReserved: 1,
        quantityAvailable: 19,
        uomCode: "ea",
        binLocation: "SECRET-1",
      }],
      createdAt: "2026-08-26T18:00:00.000Z",
      updatedAt: "2026-08-26T20:00:00.000Z",
    }],
  }, {
    parts: { access: "write", source: "default" },
  });

  const request = projected.partRequests[0];
  assert.equal(request.partNumber, "LF9009");
  assert.equal(request.manufacturer, "Fleetguard");
  assert.equal(request.approvalStatus, "approved");
  assert.deepEqual(request.allocations, []);
  assert.deepEqual(request.inventory, [{
    locationId: "location-1",
    locationName: "Workorder Yard",
    quantityAvailable: 5,
    uomCode: "ea",
    updatedAt: "2026-08-26T19:00:00.000Z",
  }]);
  for (const field of [
    "requestedByUserId", "sourceChatMessageId", "sourceAttachmentId", "rawContext",
  ]) assert.equal(field in request, false, `${field} must be absent`);
  const serialized = JSON.stringify(projected.modules.parts.data.partRequests);
  for (const secret of [
    "Remote Yard", "SECRET-1", "quantityOnHand", "quantityReserved", "Private Vendor",
    "PO-100", "unitPrice", "quoteUrl", "sourceType", "internalPrompt", "chat-1", "attachment-1",
  ]) assert.equal(serialized.includes(secret), false, `${secret} must be absent`);
});

test("office and admin parts projections preserve the existing request detail shape", () => {
  const request = {
    id: "request-1",
    rawContext: { officeEvidence: true },
    sourceChatMessageId: "chat-1",
    sourceAttachmentId: "attachment-1",
    allocations: [{ vendor: "Vendor", unitPrice: 12.5, quoteUrl: "https://vendor.example" }],
    inventory: [{ locationId: "remote-location", quantityOnHand: 4, quantityReserved: 1 }],
  };

  for (const role of ["office", "admin"]) {
    const projected = projectProtectedWorkorderDetail({
      user: { id: `${role}-1`, role },
      workorder: { id: "wo-1", companyId: "company-1", locationId: "location-1", formData: {} },
      partRequests: [request],
    }, {
      parts: { access: "write", source: "default" },
    });
    assert.deepEqual(projected.partRequests, [request]);
    assert.deepEqual(projected.modules.parts.data.partRequests, [request]);
  }
});

test("hidden Concern does not leak through new or legacy Activity entries", () => {
  const detail = { workorder: { id: "wo-1" }, timeline: [
    { id: 1, type: "field", field_key: "concern.initial", old_value: "", new_value: "secret original" },
    { id: 2, type: "field", field_key: "concern", old_value: "secret old", new_value: "secret new" },
    { id: 3, type: "field", field_key: "formData.mechanicConcern", old_value: "secret", new_value: "secret" },
    { id: 4, type: "field", field_key: "work_details_updated", old_value: JSON.stringify({ concern: "secret" }), new_value: JSON.stringify({ fieldsChanged: ["concern", "diagnosis"], concern: "secret", diagnosis: "Visible diagnosis" }) },
    { id: 5, type: "field", field_key: "work_details_updated", old_value: "{}", new_value: JSON.stringify({ fieldsChanged: ["concern"], concern: "secret" }) },
  ] };
  const projected = projectProtectedWorkorderDetail(detail, { activity: { access: "read" }, concern: { access: "hidden" }, diagnosisRepair: { access: "read" } });
  assert.deepEqual(projected.timeline.map((event) => event.id), [4]);
  assert.equal(JSON.stringify(projected).includes("secret"), false);
  assert.equal(JSON.parse(projected.timeline[0].new_value).diagnosis, "Visible diagnosis");
  const visible = projectProtectedWorkorderDetail(detail, { activity: { access: "read" }, concern: { access: "read" } });
  assert.deepEqual(visible.timeline, detail.timeline);
});

test('visible Parts exposes tax classifications only to financially authorized office staff', () => {
  const detail = { workorder: { id: 'wo-1', companyId: 'company-1', formData: {
    parts: [], laborTaxKind: 'ordinary_repair', partsTaxKind: 'replacement_parts', repairTaxConfirmed: true,
    customerDocumentAdjustments: { lineDiscounts: [] },
  } } };
  const decisions = { concern: { access: 'hidden' }, parts: { access: 'read' } };
  for (const viewerRole of ['office', 'admin']) {
    const result = projectProtectedWorkorderDetail(detail, decisions, { viewerRole, canReadCustomerFinancials: true });
    for (const data of [result.workorder.formData, result.modules.parts.data.formData]) {
      assert.equal(data.laborTaxKind, 'ordinary_repair');
      assert.equal(data.partsTaxKind, 'replacement_parts');
      assert.equal(data.repairTaxConfirmed, true);
      assert.equal(Object.hasOwn(data, 'customerDocumentAdjustments'), false);
    }
  }
  for (const options of [{ viewerRole: 'office', canReadCustomerFinancials: false }, { viewerRole: 'mechanic', canReadCustomerFinancials: true }]) {
    const result = projectProtectedWorkorderDetail(detail, decisions, options);
    for (const data of [result.workorder.formData, result.modules.parts.data.formData]) {
      for (const key of ['laborTaxKind', 'partsTaxKind', 'repairTaxConfirmed']) assert.equal(Object.hasOwn(data, key), false);
    }
  }
});

test("customer identity follows Unit visibility and update ownership", () => {
  const formData={customerAccountId:"11111111-1111-4111-8111-111111111111",customerContactId:"22222222-2222-4222-8222-222222222222",customerEmail:"private@example.com",customerPhone:"555-0100"};
  for (const viewerRole of ["office","admin","mechanic"]) {
    const visible=projectProtectedWorkorderDetail({workorder:{id:"wo",formData}},{unit:{access:"read"}},{viewerRole});
    assert.equal(visible.workorder.formData.customerAccountId,formData.customerAccountId);
    assert.equal(visible.modules.unit.data.formData.customerContactId,formData.customerContactId);
    assert.equal(Object.hasOwn(visible.workorder.formData,"customerEmail"),false);
    assert.equal(Object.hasOwn(visible.workorder.formData,"customerPhone"),false);
    const hidden=projectProtectedWorkorderDetail({workorder:{id:"wo",formData}},{unit:{access:"hidden"}},{viewerRole});
    assert.deepEqual(hidden.workorder.formData,{});
  }
  assert.deepEqual(workorderInputModules({formData:{customerAccountId:formData.customerAccountId,customerContactId:formData.customerContactId}}),["unit"]);
});
