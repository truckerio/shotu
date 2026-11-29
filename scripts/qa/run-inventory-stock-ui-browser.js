import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";

const host = "127.0.0.1";
const port = 5174;
const baseUrl = `http://${host}:${port}`;
const portIsOpen = () => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});
const waitForServer = async () => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(baseUrl)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Vite did not become ready at ${baseUrl}.`);
};
const run = (file) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [file], { stdio: "inherit", env: { ...process.env, INVENTORY_UI_BROWSER_BASE_URL: baseUrl } });
  child.once("error", reject);
  child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${file} exited ${code ?? signal}.`)));
});

assert.equal(await portIsOpen(), false, `${baseUrl} is already in use; refusing to attach this isolated fixture to another local app.`);
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--config", "frontend/vite.config.js", "--host", host, "--port", String(port)], { stdio: "inherit" });
try {
  await waitForServer();
  await run("scripts/qa/inventory-stock-task-state.browser.js");
  await run("scripts/qa/inventory-custody-case-draft.browser.js");
  await run("scripts/qa/inventory-secondary-detail-panels.browser.js");
  await run("scripts/qa/unit-parts-lifecycle-measured.browser.js");
} finally {
  vite.kill("SIGTERM");
  await new Promise((resolve) => vite.once("exit", resolve));
}
