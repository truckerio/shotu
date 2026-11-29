import test from "node:test";
import assert from "node:assert/strict";
import { ensureInformationalCustomerDocumentProfile } from "./customer-documents.repo.js";
test("stale location profile fails with a recoverable conflict instead of a null profile", async () => {
  const client={async query(sql) {
    if (sql.includes("from customer_document_profiles profile")) return {rows:[]};
    if (sql.includes("select name from companies")) return {rows:[{name:"Shop"}]};
    if (sql.includes("select 1 from location_tax_setups")) return {rows:[{}]};
    if (sql.includes("insert into customer_document_profiles")) return {rows:[]};
    if (sql.includes("select * from customer_document_profiles")) return {rows:[{id:"profile",current_version_id:"old"}]};
    return {rows:[]};
  }};
  await assert.rejects(ensureInformationalCustomerDocumentProfile({companyId:"company",locationId:"loc",actorId:"actor"},client), {statusCode:409, code:"CUSTOMER_DOCUMENT_PROFILE_UNAVAILABLE"});
});
