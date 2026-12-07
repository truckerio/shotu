import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { before, after, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
    import{WorkorderActivityStatus}from'./WorkorderActivityStatus.jsx';import{useWorkorderWorkLog}from'./useWorkorderWorkLog.js';import{api}from'../../lib/api.js';import'./workorder-work-log.css';
    function App(){const[id,setId]=useState(new URLSearchParams(location.search).get('job'));const[token,setToken]=useState(0);
      useEffect(()=>{const refresh=e=>{if(e.detail?.id)setId(e.detail.id);setToken(n=>n+1)};window.addEventListener('qa-refresh',refresh);return()=>window.removeEventListener('qa-refresh',refresh)},[]);
      const controller=useWorkorderWorkLog({request:api,workorderId:id,syncToken:token});
      return <><header style={{display:'flex',justifyContent:'flex-end',padding:16}}><WorkorderActivityStatus controller={controller} lifecycleStatus="accepted"/></header><output aria-label="Current job">{id}</output></>}
    createRoot(document.getElementById('root')).render(<App/>);`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/status.js", format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent",
});
const jobs = new Map();
const pending = new Set();
let server, browser, base;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function reached(promise) {
  let timer;
  try { await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Expected fixture request did not arrive")), 3000); })]); }
  finally { clearTimeout(timer); }
}
function job(status = "active") { const id = randomUUID(); const data = { activityStatus: status, version: 1, canChangeStatus: true, entries: [] }; const state = { id, data, gets: [], writes: [], reads: 0 }; jobs.set(id, state); return state; }
function holdRead(state, { status = 200, data = { ...state.data } } = {}) {
  const started = deferred(), released = deferred();
  const gate = { started: started.promise, release: () => { released.resolve(); pending.delete(gate); } };
  pending.add(gate);
  state.gets.push(async () => { started.resolve(); await released.promise; return { status, data }; });
  return gate;
}
before(async () => {
  server = createServer(async (req, res) => {
    const match = req.url.match(/^\/api\/workorders\/([^/]+)\/work-log$/);
    if (match) {
      const state = jobs.get(match[1]); let result;
      if (req.method === "PATCH") {
        let body = ""; for await (const chunk of req) body += chunk;
        const input = JSON.parse(body); state.writes.push(input);
        if (state.writeGate) { state.writeGate.started.resolve(); await state.writeGate.released.promise; }
        if (state.writeDenial) result = { status: state.writeDenial, data: { error: "QA save denied" } };
        else if (input.expectedVersion !== state.data.version) result = { status: 409, data: { message: "Changed elsewhere" } };
        else { state.data = { ...state.data, activityStatus: input.status, version: state.data.version + 1 }; result = { status: 200, data: state.data }; }
      } else { state.reads++; result = state.gets.length ? await state.gets.shift()() : state.readDenial ? { status: state.readDenial, data: { error: "QA read denied" } } : { status: 200, data: state.data }; }
      res.writeHead(result.status, { "content-type": "application/json" }); res.end(JSON.stringify(result.data)); return;
    }
    const file = outputFiles.find(f => req.url.split("?")[0] === "/" + f.path.split("/").at(-1));
    res.setHeader("content-type", file ? req.url.endsWith(".css") ? "text/css" : "text/javascript" : "text/html");
    res.end(file?.contents || '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/status.css"><div id="root"></div><script type="module" src="/status.js"></script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { for (const gate of pending) gate.release(); await browser?.close(); await new Promise(resolve => server.close(resolve)); });
async function opened(state) { const page = await browser.newPage({ viewport: { width: 1440, height: 900 } }); page.setDefaultTimeout(3000); await page.goto(base + "/?job=" + state.id); const trigger = page.locator('button[aria-label="Workorder status"]'); await trigger.waitFor(); return { page, trigger }; }
const refresh = (page, id) => page.evaluate(id => window.dispatchEvent(new CustomEvent("qa-refresh", { detail: { id } })), id);
const response = (page, method = "GET") => {
  const waiting = page.waitForResponse(r => r.url().includes("/work-log") && r.request().method() === method);
  void waiting.catch(() => {}); // A preceding assertion may fail before the response is awaited.
  return waiting;
};

for (const width of [320, 390, 768, 1440]) test(`open status menu survives background refresh after resizing to ${width}px`, async () => {
  const state = job(); const { page, trigger } = await opened(state); let gate;
  try {
    await page.setViewportSize({ width, height: 900 }); await trigger.click(); await page.getByRole("option", { name: "Waiting for office", exact: true }).waitFor();
    const original = await trigger.elementHandle(); state.data = { ...state.data, version: 2 }; gate = holdRead(state);
    await refresh(page); await reached(gate.started);
    assert.equal(await original.evaluate(e => e.isConnected), true, "Refreshing must not unmount the status control");
    assert.equal(await trigger.isEnabled(), true, "A background read must not disable the open selector");
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    const read = response(page); gate.release(); await read;
    await page.locator(".workorder-status-popover").evaluate(e => Promise.all(e.getAnimations().map(a => a.finished.catch(() => {}))));
    const geometry = await page.locator(".workorder-status-popover").evaluate(e => ({ left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, width: innerWidth,
      labels: [...e.querySelectorAll('.dropdown-select-option-label')].map(label => { const r = document.createRange(); r.selectNodeContents(label); return { lines: r.getClientRects().length, clipped: label.scrollWidth > label.clientWidth + 1 }; }) }));
    assert.ok(geometry.left >= 0 && geometry.right <= geometry.width, JSON.stringify(geometry));
    assert.ok(geometry.labels.every(label => label.lines === 1 && !label.clipped));
    const save = response(page, "PATCH"); await page.getByRole("option", { name: "On hold", exact: true }).click(); await save;
    await page.waitForFunction(() => document.querySelector('[aria-label="Workorder status"]')?.textContent.trim() === "On hold");
    assert.equal(state.writes[0].expectedVersion, 2, "Selection uses the refreshed server version");
    await page.reload(); await trigger.waitFor(); assert.equal((await trigger.innerText()).trim(), "On hold");
  } finally { gate?.release(); await page.close(); }
});

test("a pending background read cannot replace a newer saved status", async () => {
  const state = job(); const { page, trigger } = await opened(state); const gate = holdRead(state);
  try {
    await trigger.click(); const pendingRead = page.waitForRequest(r => r.method() === "GET" && r.url().includes("/work-log")); await refresh(page); await reached(gate.started); const request = await pendingRead;
    assert.equal(await trigger.isEnabled(), true);
    const save = response(page, "PATCH"); await page.getByRole("option", { name: "On hold", exact: true }).click(); await save;
    gate.release(); await request.response(); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal((await trigger.innerText()).trim(), "On hold", "Late read must not overwrite the saved status");
    assert.equal(state.writes.length, 1); assert.equal(state.data.version, 2);
  } finally { gate.release(); await page.close(); }
});

for (const status of [401, 403, 404, 500]) test(`background read ${status} handles the existing status safely`, async () => {
  const state = job(); const { page, trigger } = await opened(state); const gate = holdRead(state, { status, data: { message: "QA read failure" } });
  try {
    await refresh(page); await reached(gate.started); const read = response(page); gate.release(); await read; await page.getByRole("alert").waitFor();
    if (status === 500) { assert.equal((await trigger.innerText()).trim(), "Active"); assert.equal(await trigger.isEnabled(), true); }
    else { assert.equal((await trigger.innerText()).trim(), "Unavailable"); assert.equal(await trigger.isEnabled(), false); }
    await page.getByRole("button", { name: "Retry", exact: true }).click(); await page.waitForFunction(() => document.querySelector('[aria-label="Workorder status"]')?.textContent.trim() === "Active");
  } finally { gate.release(); await page.close(); }
});

test("changing workorder hides the previous status while its read finishes", async () => {
  const first = job(); const second = job("ready"); const { page, trigger } = await opened(first); const old = holdRead(first); const next = holdRead(second);
  try {
    await refresh(page); await reached(old.started); await refresh(page, second.id); await reached(next.started);
    assert.equal(await trigger.count(), 0, "Old workorder controls must not remain visible"); old.release();
    const read = response(page); next.release(); await read; await trigger.waitFor(); assert.equal((await trigger.innerText()).trim(), "Ready to start");
  } finally { old.release(); next.release(); await page.close(); }
});


test("a real pending save stays locked during another refresh", async () => {
  const state = job(); const { page, trigger } = await opened(state);
  const started = deferred(), released = deferred(); state.writeGate = { started, released };
  try {
    await trigger.click(); const save = response(page, "PATCH");
    await page.getByRole("option", { name: "On hold", exact: true }).click(); await reached(started.promise);
    const reads = state.reads; assert.equal(await trigger.isEnabled(), false);
    await refresh(page); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(state.reads, reads, "Refresh must not interrupt a pending write");
    assert.equal(await trigger.isEnabled(), false);
    released.resolve(); await save; await page.waitForFunction(() => { const e = document.querySelector('[aria-label="Workorder status"]'); return e && !e.disabled && e.textContent.trim() === "On hold"; });
    assert.equal(state.writes.length, 1);
  } finally { released.resolve(); await page.close(); }
});


for (const status of [401, 403, 404]) test(`denied status save ${status} reconciles lost read access`, async () => {
  const state = job(); const { page, trigger } = await opened(state); const old = holdRead(state);
  try {
    await trigger.click(); await refresh(page); await reached(old.started);
    state.writeDenial = status; state.readDenial = status;
    const save = response(page, "PATCH"); await page.getByRole("option", { name: "On hold", exact: true }).click(); assert.equal((await save).status(), status);
    await page.waitForFunction(() => document.querySelector('[aria-label="Workorder status"]')?.textContent.trim() === "Unavailable");
    assert.equal(await trigger.isEnabled(), false); assert.ok(state.reads >= 3, "A denied save must recheck current read access");
    old.release(); assert.equal(state.data.activityStatus, "active");
  } finally { old.release(); await page.close(); }
});

test("write-only denial reconciles the latest readable status", async () => {
  const state = job(); const { page, trigger } = await opened(state);
  try {
    state.writeDenial = 403; state.data = { ...state.data, version: 2, canChangeStatus: false };
    await trigger.click(); const save = response(page, "PATCH"); await page.getByRole("option", { name: "On hold", exact: true }).click(); assert.equal((await save).status(), 403);
    await page.waitForFunction(() => { const e = document.querySelector('[aria-label="Workorder status"]'); return e?.disabled && e.textContent.trim() === "Active"; });
    assert.ok(state.reads >= 2); await page.getByRole("alert").waitFor(); assert.equal(state.data.activityStatus, "active");
  } finally { await page.close(); }
});
