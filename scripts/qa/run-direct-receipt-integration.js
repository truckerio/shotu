import pg from "pg";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

// Provision an isolated database, migrate from zero, run real transaction tests,
// then remove only this run's database. Never run fixture writes against the app DB.
const target = new URL(process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) throw new Error("Local PostgreSQL is required.");
target.pathname = "/postgres";
const admin = new pg.Client({ connectionString: target.href });
await admin.connect();
const databaseName = `receipt_test_${randomUUID().replaceAll("-", "")}`;
try {
  await admin.query(`create database ${databaseName}`);
  target.pathname = `/${databaseName}`;
  process.env.DATABASE_URL = target.href;
  const { migrate } = await import("../../src/server/db/migrate.js");
  const { closePool } = await import("../../src/server/db/pool.js");
  try { await migrate(); } finally { await closePool(); }
  const result = spawnSync(process.execPath, ["--test", "src/server/modules/inventory/inventory-count-imports.integration.test.js", "src/server/modules/inventory/workorder-part-fitment.integration.test.js", "src/server/modules/inventory/part-compatibility.integration.test.js", "src/server/modules/inventory/manufacturer-part-identity.integration.test.js", "src/server/modules/inventory/direct-inventory-receipt.integration.test.js", "src/server/modules/inventory/inventory-stock-attention.integration.test.js", "src/server/modules/inventory/inventory-fcfs-costing.integration.test.js", "src/server/modules/inventory/inventory-stock-tasks-position.integration.test.js", "src/server/modules/inventory/inventory-purchasing-demand.integration.test.js", "src/server/modules/inventory/purchase-order-approval.integration.test.js", "src/server/modules/inventory/purchase-order-bills.integration.test.js",
    "src/server/modules/inventory/inventory-reuse.integration.test.js",
    "src/server/modules/inventory/inventory-takeoff-reports.integration.test.js",
    "src/server/modules/inventory/inventory-position-count-cost.integration.test.js",
    "src/server/modules/inventory/purchase-new-part-receipt.integration.test.js",
    "src/server/modules/inventory/inventory-reuse-nonserialized.integration.test.js",
    "src/server/modules/inventory/inventory-reuse-lifecycle.integration.test.js",
    "src/server/modules/inventory/inventory-reuse-module-access-lock.integration.test.js",
    "src/server/modules/inventory/inventory-exact-position-lifecycle.integration.test.js",
    "src/server/modules/inventory/inventory-unit-workorder.integration.test.js",
    "src/server/modules/inventory/inventory-positions.integration.test.js",
  ], {
    env: { ...process.env, RUN_DIRECT_RECEIPT_INTEGRATION: "1", RUN_POSTGRES_INTEGRATION: "1" }, stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  // Custody's source-lock race needs both direct and queued policy-lock cases.
  // Other fixtures delete policy rows during cleanup, so finish them first.
  if(result.status === 0){
    const custody = spawnSync(process.execPath,["--test","src/server/modules/inventory/inventory-task-queue.integration.test.js"],{
      env:{...process.env,RUN_POSTGRES_INTEGRATION:"1"},stdio:"inherit",
    });
    if(custody.error)throw custody.error;
    process.exitCode=custody.status ?? 1;
  }
} finally {
  await admin.query(`drop database if exists ${databaseName} with (force)`);
  await admin.end();
}
