import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptInvitationSchema,
  createInvitationSchema,
  createLocationSchema,
  updateLocationSchema,
  resetManagedUserPasswordSchema,
  updateManagedUserStatusSchema,
  updateManagedUserLocationsSchema,
  updateLocationTemplateSchema,
  updateLocationWorkorderPolicySchema,
  updateCompanyWorkorderModulePolicySchema,
} from "./admin.schemas.js";

test("location input keeps the admin model compact", () => {
  assert.deepEqual(createLocationSchema.parse({ name: "Texas Yard" }), {
    name: "Texas Yard",
    type: "yard",
    address: "",
  });
});

test("location input accepts database company UUIDs including the legacy default company", () => {
  for (const companyId of ["00000000-0000-0000-0000-000000000001", "33333333-3333-4333-8333-333333333333"]) {
    assert.equal(createLocationSchema.parse({ companyId, name: "QA Shop" }).companyId, companyId);
    assert.equal(updateLocationSchema.parse({ companyId, address: "QA address" }).companyId, companyId);
  }
  for (const companyId of ["", "not-a-company", "00000000-0000-0000-0000-00000000000g", "00000000000000000000000000000001"]) {
    assert.equal(createLocationSchema.safeParse({ companyId, name: "QA Shop" }).success, false);
    assert.equal(updateLocationSchema.safeParse({ companyId }).success, false);
  }
});

test("location invites allow operating and company-wide admin roles", () => {
  assert.equal(createInvitationSchema.parse({ name: "Sam Tech", email: "sam@example.com", role: "mechanic" }).role, "mechanic");
  assert.equal(createInvitationSchema.parse({ name: "Admin", email: "admin2@example.com", role: "admin" }).role, "admin");
  assert.deepEqual(
    createInvitationSchema.parse({
      name: "Sam Tech",
      email: "sam@example.com",
      role: "mechanic",
      locationIds: ["11111111-1111-4111-8111-111111111111"],
    }).locationIds,
    ["11111111-1111-4111-8111-111111111111"],
  );
});

test("managed user locations are validated and de-duplicated", () => {
  assert.deepEqual(
    updateManagedUserLocationsSchema.parse({
      locationIds: [
        "11111111-1111-4111-8111-111111111111",
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ],
    }),
    {
      locationIds: [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ],
    },
  );
  assert.equal(
    updateManagedUserLocationsSchema.parse({
      companyId: "33333333-3333-4333-8333-333333333333",
      locationIds: [],
    }).companyId,
    "33333333-3333-4333-8333-333333333333",
  );
  assert.throws(() => updateManagedUserLocationsSchema.parse({ locationIds: ["not-a-location"] }));
});

test("invite acceptance requires a strong password and normalized username shape", () => {
  assert.equal(acceptInvitationSchema.parse({ username: "sam.tech", password: "LongPassword1!" }).username, "sam.tech");
  assert.throws(() => acceptInvitationSchema.parse({ username: "bad user", password: "short" }));
});

test("template requires the full location-owned header and footer contract", () => {
  const value = updateLocationTemplateSchema.parse({
    headerTitle: "TEXAS YARD WORKORDER",
    brandTop: "PRO TEC",
    brandBottom: "REPAIR",
    warrantyText: "Warranty",
    responsibilityText: "Responsibility",
    authorizationText: "Authorization",
  });
  assert.equal(value.headerTitle, "TEXAS YARD WORKORDER");
});

test("admin user management validates account status and strong replacement passwords", () => {
  assert.deepEqual(updateManagedUserStatusSchema.parse({ active: false }), { active: false });
  assert.equal(
    resetManagedUserPasswordSchema.parse({ password: "LongPassword1!" }).password,
    "LongPassword1!",
  );
  assert.throws(() => updateManagedUserStatusSchema.parse({ active: "false" }));
  assert.throws(() => resetManagedUserPasswordSchema.parse({ password: "short" }));
});

test("location workorder policy accepts mechanic parts and V2 module access decisions", () => {
  assert.deepEqual(
    updateLocationWorkorderPolicySchema.parse({
      mechanicCanRecordParts: true,
      moduleAccess: {
        surveillance: {
          create: {
            unit: "write",
            location: "required",
            concern: "required",
          },
        },
      },
      userModuleAccess: {
        "11111111-1111-4111-8111-111111111111": {
          create: {
            unit: "write",
          },
        },
      },
    }),
    {
      mechanicCanRecordParts: true,
      moduleAccess: {
        surveillance: {
          create: {
            unit: "write",
            location: "required",
            concern: "required",
          },
        },
      },
      userModuleAccess: {
        "11111111-1111-4111-8111-111111111111": {
          create: {
            unit: "write",
          },
        },
      },
    },
  );
  assert.throws(() => updateLocationWorkorderPolicySchema.parse({}));
  assert.throws(() => updateLocationWorkorderPolicySchema.parse({ mechanicCanRecordParts: "true" }));
  assert.throws(() => updateLocationWorkorderPolicySchema.parse({
    mechanicCanRecordParts: true,
    moduleAccess: { mechanic: { detail: { odoo: "super-admin" } } },
  }));
  assert.throws(() => updateLocationWorkorderPolicySchema.parse({
    mechanicCanRecordParts: true,
    userModuleAccess: { "not-a-user-id": { create: { unit: "write" } } },
  }));
});

test("company module policy accepts sparse registered access decisions", () => {
  assert.deepEqual(updateCompanyWorkorderModulePolicySchema.parse({
    moduleAccess: {
      office: { detail: { odoo: "read" } },
    },
  }), {
    moduleAccess: {
      office: { detail: { odoo: "read" } },
    },
    userModuleAccess: {},
  });
  assert.throws(() => updateCompanyWorkorderModulePolicySchema.parse({
    moduleAccess: { office: { detail: { odoo: "owner" } } },
  }));
  assert.throws(() => updateCompanyWorkorderModulePolicySchema.parse({
    moduleAccess: { office: { detail: { unknown: "write" } } },
  }));
});

test("editing a location address leaves its type and all omitted fields unchanged",()=>{
  assert.deepEqual(updateLocationSchema.parse({address:"15 Frontage Rd"}),{address:"15 Frontage Rd"});
  assert.deepEqual(updateLocationSchema.parse({name:"Shop"}),{name:"Shop"});
});
