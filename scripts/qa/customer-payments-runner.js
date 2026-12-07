import pg from "pg";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const source = new URL(process.env.DATABASE_URL || "");
if (!["localhost", "127.0.0.1", "[::1]"].includes(source.hostname) || !/^postgres(?:ql)?:$/.test(source.protocol)) {
  throw new Error("Payment integration requires a loopback PostgreSQL database URL.");
}
const databaseName = `customer_payments_test_${randomUUID().replaceAll("-", "")}`;
const adminUrl = new URL(source.href);
adminUrl.pathname = "/postgres";
adminUrl.search = "";
const disposableUrl = new URL(adminUrl.href);
disposableUrl.pathname = `/${databaseName}`;
const admin = new pg.Client({ connectionString: adminUrl.href });
const environment = { ...process.env, DATABASE_URL: disposableUrl.href, RUN_CUSTOMER_PAYMENT_INTEGRATION: "1" };

function runNode(...args) {
  const result = spawnSync(process.execPath, args, { env: environment, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Payment integration step failed: node ${args.join(" ")}`);
}

const legacy = await mkdtemp(join(tmpdir(), "customer-payments-legacy-"));
let created = false;
try {
  // Reuse the real migrator with the exact previous migration set.
  await mkdir(join(legacy, "migrations"));
  await copyFile("src/server/db/migrate.js", join(legacy, "migrate.mjs"));
  await symlink(join(process.cwd(), "src/server/db/pool.js"), join(legacy, "pool.js"));
  const migrations = await readdir("src/server/db/migrations");
  await Promise.all(migrations.filter((name) => name.endsWith(".sql") && Number.parseInt(name, 10) < 227)
    .map((name) => copyFile(join("src/server/db/migrations", name), join(legacy, "migrations", name))));
  await admin.connect();
  await admin.query(`create database "${databaseName}"`);
  created = true;
  runNode(await realpath(join(legacy, "migrate.mjs")));
  runNode("scripts/qa/customer-payments-fixture.js", "--seed-legacy");
  runNode("src/server/db/migrate.js");
  runNode("src/server/db/migrate.js");
  runNode("--test", "scripts/qa/customer-payments.integration.test.js");
} finally {
  if (created) await admin.query(`drop database if exists "${databaseName}" with (force)`);
  await admin.end();
  await rm(legacy, { recursive: true, force: true });
}
