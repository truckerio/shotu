import pg from "pg";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const source = new URL(process.env.DATABASE_URL || "postgresql://invalid");
if (!["127.0.0.1", "localhost", "[::1]"].includes(source.hostname) || !["postgresql:", "postgres:"].includes(source.protocol)) {
  throw new Error("Set DATABASE_URL to loopback PostgreSQL for the disposable vehicle service plan suite.");
}
const name = `vehicle_service_plans_test_${randomUUID().replaceAll("-", "")}`;
const adminUrl = new URL(source);
adminUrl.pathname = "/postgres";
adminUrl.search = "";
const disposable = new URL(adminUrl);
disposable.pathname = `/${name}`;
const env = { ...process.env, DATABASE_URL:disposable.href, RUN_VEHICLE_SERVICE_PLANS_INTEGRATION:"1" };
const admin = new pg.Client({ connectionString:adminUrl.href });

function node(args) {
  const result = spawnSync(process.execPath, args, { env, stdio:"inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Vehicle service plan check failed (${result.status}): node ${args.join(" ")}`);
}

await admin.connect();
let created = false;
try {
  await admin.query(`create database "${name}"`);
  created = true;
  node(["src/server/db/migrate.js"]);
  node(["src/server/db/migrate.js"]);
  node(["--test", "scripts/qa/service-plans.integration.test.js"]);
} finally {
  try {
    if (created) await admin.query(`drop database "${name}" with (force)`);
  } finally {
    await admin.end();
  }
}
