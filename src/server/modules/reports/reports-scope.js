import { effectiveCompanyContext, effectiveCompanyRole } from "../../auth/company-role.js";
import { PERMISSION } from "../../auth/permissions.js";
import { InventoryError, inventoryNotFound } from "../inventory/inventory.errors.js";

function forbidden(message = "Reports require Office or Admin financial access.") {
  return new InventoryError(message, { code: "REPORTS_FORBIDDEN", statusCode: 403 });
}

export async function authorizeReportScope(definition, context, dependencies = {}) {
  if (!context?.actor) throw forbidden();
  if (context.sessionMode === "kiosk") throw forbidden();
  const role = effectiveCompanyRole(context, definition.companyId);
  if (!role) throw inventoryNotFound();
  if (!['office', 'admin'].includes(role)) throw forbidden();
  const companyContext = effectiveCompanyContext(context, definition.companyId);
  if (!companyContext.permissions.has(PERMISSION.INVENTORY_COST_READ)) throw forbidden();

  const client = dependencies.client;
  if (!client?.query) throw new TypeError("Report authorization requires a database client.");
  const company = (await client.query(
    "select id,name from companies where id=$1",
    [definition.companyId],
  )).rows[0];
  if (!company) throw inventoryNotFound();
  const locations = (await client.query(
    `select id,company_id,name
       from locations
      where company_id=$1 and active=true and id=any($2::uuid[])
      order by name,id`,
    [definition.companyId, definition.locationIds],
  )).rows;
  if (locations.length !== definition.locationIds.length) throw inventoryNotFound();
  if (role !== "admin" && locations.some((location) => !context.locationIds?.has(location.id))) throw inventoryNotFound();
  return {
    actorId: context.actor.id,
    company: { id: company.id, name: company.name },
    companyId: company.id,
    locations: locations.map((location) => ({ id: location.id, name: location.name })),
    locationIds: locations.map((location) => location.id),
    role,
  };
}
