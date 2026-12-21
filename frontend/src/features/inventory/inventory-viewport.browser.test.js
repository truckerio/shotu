import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";
// Exercise production components and styles in the Office embedded hierarchy.
// No database, accounts, inventory mutations, or running application is needed.
const { outputFiles } = buildSync({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../typography.css'; import '../../styles.css';
import '../office/office.css'; import './inventory-workspace.css'; import './inventory-workflows.css';
import '../../styles/workspace-consistency.css';
import {PurchasingSplitView} from './PurchasingSplitView.jsx'; import {PurchaseOrderDocument} from './PurchaseOrderDocument.jsx';
import {InboundInvoiceDocument} from './InboundInvoiceDocument.jsx';
import {PageHeader} from '../../components/layout/PageHeader.jsx';
import {OperationalCollectionPage,OperationalCollectionRow,OperationalCollectionCell} from '../../components/operations/OperationalCollectionPage.jsx';
import {CheckpointCollection} from '../../components/ui/CheckpointCollection.jsx';
import {ReportsWorkspace} from '../reports/ReportsWorkspace.jsx';
const params=new URLSearchParams(location.search), mode=params.get('mode')||'stock', state=params.get('state'), count=state?0:params.get('long')?100:2;
const rows=Array.from({length:count},(_,id)=>({id:String(id),name:'Part '+(id+1)}));
function List({name}){const queue={pages:[{page:1,items:rows}],total:rows.length,pageCount:1,jumpRevision:0,loading:state==='loading',error:state==='error'?new Error('Unable to load records'):null,loadingMore:false,loadNext:async()=>{},loadPrevious:async()=>{},retry:()=>{}};
return <CheckpointCollection queue={queue} pageSize={100} storageKey={mode+name+count} ariaLabel={name} label="records" columns={[{id:'name',label:'Part'},{id:'qty',label:'Quantity'}]} renderItem={row=><OperationalCollectionRow key={row.id}><OperationalCollectionCell label="Part"><button>{row.name}</button></OperationalCollectionCell><OperationalCollectionCell label="Quantity">1 ea</OperationalCollectionCell></OperationalCollectionRow>}/>;}
function Content(){if(mode==='reports')return <ReportsWorkspace locations={[{id:'shop',name:'QA shop',companyId:'company'}]}/>;
if(mode==='purchases')return <section className="inventory-workflows inventory-purchases-shell"><section className="inventory-workflows purchase-orders-page"><div className="inventory-workflow-toolbar"><button>Location: QA shop</button></div><PurchasingSplitView actorId="qa" left={params.has('po') ? <div className="purchasing-inline-detail"><nav>All orders</nav><div className="inventory-workflows purchase-order-detail"><PurchaseOrderDocument order={{number:'QA-PO',status:'ordered',lines:[],currency:'USD',total:0}} statusLabel="Ordered" /></div></div> : params.has('unlinked') ? <section className="purchasing-pair-state"><h3>Purchase order</h3><p>No linked purchase order</p><button>All orders</button></section> : <div className="purchasing-pane-list"><header className="purchasing-pane-header"><h3>Orders</h3></header><List name="Orders"/></div>} right={<div className="inventory-inbound-workspace"><header className="purchasing-pane-header"><h3>Receipts</h3></header>{params.has("bill") ? <InboundInvoiceDocument item={{id:"delivery",locationId:"shop",invoiceRunId:"qa"}} onOpenInvoice={params.has("review") ? () => {window.openedInvoice=true;} : undefined}/> : <List name="Receipts"/>}</div>}/></section></section>;
return <><div className="operational-collection-tabs-wrap"><button>By part</button><button>By location</button></div><div className="operational-collection-toolbar"><label>Search<input aria-label="Search stock"/></label></div><List name="Stock"/></>;}
const admin=params.get('role')==='admin';
const workspace=<OperationalCollectionPage presentation={admin?'page':'embedded'} title={mode} showTitle={admin} className={'inventory-workspace '+(mode==='form'?'is-invoice-workflow':'is-section-root')}>{mode==='form'?<form>{Array.from({length:80},(_,i)=><p key={i}>Receipt field {i}</p>)}<button>Finish review</button></form>:<section className="operational-collection-surface inventory-section-surface" aria-label="Work surface"><Content/></section>}</OperationalCollectionPage>;
createRoot(document.getElementById('root')).render(admin?<div className="admin-shell">{workspace}</div>:<main className="prototype mechanic-home office-home workspace-operations is-inventory-workspace"><div className="office-shell"><nav aria-label="Office navigation">Office</nav><div className="office-main-content"><PageHeader title={mode}/><section className="office-layout is-drafts"><section className="mechanic-queue-shell office-table-shell is-frameless-collection">{workspace}</section></section></div></div></main>);
`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" }, bundle: true, write: false, outfile: "/virtual/viewport.js", format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"test"' } });
let server, browser, base, artifacts;
before(async () => {
    artifacts = await mkdtemp(join(tmpdir(), "inventory-viewport-"));
    server = createServer(async (req, res) => {
        if (req.url.startsWith("/api/")) {
            for await (const _ of req) { } // Consume request before returning fixture data.
            const rows = Array.from({ length: 40 }, (_, i) => ({ deliveryLineId: String(i), receivedAt: "2026-12-06T12:00:00Z", reference: "Receipt " + i, supplier: { name: "Supplier" }, part: { partNumber: "PART-" + i, description: "Recorded part" }, uomCode: "ea", currency: "USD", usableQuantity: "1", unitCost: "10", receivedPurchaseValue: "10" }));
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ result: { title: "Received purchases", effectiveScope: { locations: [{ name: "QA shop" }], timezone: "UTC" }, sourceFreshness: {}, coverage: { notices: [] }, summaries: [{ id: "value", label: "Received purchase value", currency: "USD", value: "400" }], rows, charts: [{ id: "received-purchase-trend:USD", title: "Purchases over time", kind: "line", currency: "USD", points: [{ key: "2026-12-06", label: "2026-12-06", value: "400" }] }, { id: "received-purchase-suppliers:USD", title: "By supplier", kind: "bar", currency: "USD", points: [{ key: "supplier", label: "Supplier", value: "400" }] }], pagination: { page: 1, pageCount: 1, total: 40, pageSize: 100 }, export: { contentHash: "test", rowCount: 40 } } }));
            return;
        }
        const asset = outputFiles.find(f => req.url === "/" + f.path.split("/").at(-1));
        res.setHeader("content-type", asset ? req.url.endsWith(".css") ? "text/css" : "text/javascript" : "text/html");
        res.end(asset?.contents || '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><link rel="stylesheet" href="/viewport.css"><script type="module" src="/viewport.js"></script>');
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    base = "http://127.0.0.1:" + server.address().port;
    browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise(resolve => server?.close(resolve)); console.log("Viewport artifacts: " + artifacts); });
async function opened(mode, size, long = false, extra = "") { const page = await browser.newPage({ viewport: size }); await page.goto(base + "/?mode=" + mode + (long ? "&long=1" : "") + extra); if (mode === 'form') {
    await page.getByRole("button", { name: "Finish review", exact: true }).waitFor();
    return page;
} await page.getByRole("region", { name: "Work surface", exact: true }).waitFor(); if (mode === 'reports')
    await page.getByRole('heading', { name: 'Received purchases', exact: true }).waitFor();
else if (!extra.includes('state='))
    await page.getByText('Part 1', { exact: true }).first().waitFor();
else
    await page.locator('.checkpoint-collection-footer').waitFor(); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); return page; }
async function bounds(page) { return page.evaluate(() => ({ height: innerHeight, width: innerWidth, pageHeight: document.documentElement.scrollHeight, pageWidth: document.documentElement.scrollWidth, main: document.querySelector('.office-main-content, .inventory-workspace').getBoundingClientRect().toJSON(), surface: document.querySelector('.inventory-section-surface').getBoundingClientRect().toJSON(), footers: [...document.querySelectorAll('.checkpoint-collection-footer')].map(e => e.getBoundingClientRect().toJSON()) })); }
for (const size of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 1024, height: 600 }])
    for (const mode of ['reports', 'stock', 'purchases'])
        for (const long of mode === 'reports' ? [true] : [false, true]) {
            test(mode + ' fits ' + size.width + 'x' + size.height + (long ? ' long' : ' short'), async () => {
                const page = await opened(mode, size, long);
                try {
                    const g = await bounds(page);
                    assert.ok(g.pageHeight <= g.height + 1, 'Outer page grows: ' + JSON.stringify(g));
                    assert.ok(g.pageWidth <= g.width + 1, 'Horizontal overflow');
                    assert.ok(g.surface.width >= g.main.width - 20, 'Surface must fill main column: ' + JSON.stringify(g));
                    assert.ok(g.surface.bottom >= g.height - 20 && g.surface.bottom <= g.height + 1, 'Surface does not fill available height: ' + JSON.stringify(g));
                    for (const f of g.footers)
                        assert.ok(f.bottom <= g.surface.bottom + 1 && f.bottom >= g.surface.bottom - 20, 'Footer must stay at surface bottom: ' + JSON.stringify(g));
                    if (mode === 'purchases') {
                        const gaps = await page.locator('.purchasing-split-pane').evaluateAll(panes => panes.map(pane => pane.getBoundingClientRect().bottom - pane.querySelector('.checkpoint-collection').getBoundingClientRect().bottom));
                        for (const gap of gaps)
                            assert.ok(gap >= 8 && gap <= 16, 'Inner purchasing card needs a small bottom inset: ' + gap);
                    }
                    if (mode === 'reports') {
                        const toolbar = await page.locator('.reports-toolbar').boundingBox();
                        await page.locator('.reports-tab-content').hover();
                        await page.mouse.wheel(0, 4000);
                        await page.getByText('Receipt 39', { exact: true }).waitFor();
                        await page.waitForFunction(() => { const row = [...document.querySelectorAll('.reports-table [role="row"]')].at(-1)?.getBoundingClientRect(), body = document.querySelector('.reports-tab-content').getBoundingClientRect(); return row && row.top >= body.top && row.bottom <= body.bottom + 1; });
                        const after = await page.locator('.reports-toolbar').boundingBox();
                        assert.equal(Math.round(after.y), Math.round(toolbar.y), 'Report controls moved with content');
                        assert.equal(await page.evaluate(() => scrollY), 0);
                    }
                    else if (long) {
                        const list = page.getByRole('table', { name: mode === 'stock' ? 'Stock' : 'Orders', exact: true });
                        await list.hover();
                        await page.mouse.wheel(0, 10000);
                        await page.waitForFunction(() => { const table = document.querySelector('.checkpoint-queue-scroll'), row = [...table.querySelectorAll('.operational-collection-row')].at(-1)?.getBoundingClientRect(), box = table.getBoundingClientRect(); return table.scrollTop > 0 && row && row.top >= box.top && row.bottom <= box.bottom + 1; });
                        await list.getByRole('button', { name: 'Part 99', exact: true }).press('Tab');
                        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Part 100');
                        assert.equal(await page.evaluate(() => scrollY), 0);
                    }
                    if (size.width === 1440)
                        await page.screenshot({ path: join(artifacts, mode + (long ? '-long' : '-short') + '.png') });
                }
                finally {
                    await page.close();
                }
            });
        }
for (const mode of ['reports', 'stock', 'purchases'])
    test(mode + ' keeps native phone scrolling', async () => { const page = await opened(mode, { width: 390, height: 844 }, true); try {
        const g = await bounds(page);
        assert.ok(g.pageWidth <= 390);
        assert.ok(g.pageHeight > 844);
        assert.equal(await page.locator('.inventory-section-surface').evaluate(e => getComputedStyle(e).overflowY), 'visible');
        await page.mouse.wheel(0, 1500);
        await page.waitForFunction(() => scrollY > 0);
    }
    finally {
        await page.close();
    } });
for (const state of ['empty', 'loading', 'error'])
    test('Stock ' + state + ' still fills its workspace', async () => { const page = await opened('stock', { width: 1440, height: 900 }, false, '&state=' + state); try {
        const g = await bounds(page);
        assert.ok(g.surface.bottom >= 880 && g.surface.bottom <= 900);
        assert.ok(g.footers[0].bottom >= g.surface.bottom - 20);
        if (state === 'error')
            await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    }
    finally {
        await page.close();
    } });
for (const mode of ['reports', 'stock', 'purchases'])
    test('Admin ' + mode + ' uses the same full-height surface', async () => { const page = await opened(mode, { width: 1440, height: 900 }, true, '&role=admin'); try {
        const g = await bounds(page);
        assert.ok(g.pageHeight <= 901);
        assert.ok(g.surface.bottom >= 880 && g.surface.bottom <= 901);
        assert.ok(g.surface.width >= g.main.width - 20);
    }
    finally {
        await page.close();
    } });
test('Short tablet/200% zoom report keeps controls and final record reachable', async () => { const page = await opened('reports', { width: 720, height: 450 }, true); try {
    await page.screenshot({ path: join(artifacts, 'short-tablet.png'), fullPage: true });
    const g = await bounds(page);
    assert.ok(g.pageHeight <= 451, JSON.stringify(g));
    await page.locator('.reports-tab-content').hover();
    await page.mouse.wheel(0, 10000);
    await page.getByText('Receipt 39', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const filter = page.getByRole('dialog', { name: 'Filters', exact: true });
    await filter.waitFor();
    const box = await page.locator('.reports-filter-popover').boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 451, 'Filter clipped by bounded workspace');
    const last = filter.locator('input:visible').last();
    await last.press('End');
    const field = await last.boundingBox();
    assert.ok(field.y >= box.y && field.y + field.height <= box.y + box.height + 1, 'Last filter field unreachable');
    await filter.press('Escape');
}
finally {
    await page.close();
} });
test('Receipt review remains scrollable inside the bounded Office shell', async () => { const page = await opened('form', { width: 1440, height: 900 }); try {
    const body = page.locator('.operational-collection-page-body');
    await body.hover();
    await page.mouse.wheel(0, 10000);
    await page.waitForTimeout(50);
    assert.ok(await body.evaluate(e => e.scrollTop > 0), 'Long workflow has no scroll owner');
    assert.equal(await page.evaluate(() => scrollY), 0);
}
finally {
    await page.close();
} });

async function openBill(review = false) {
    const page = await browser.newPage({ viewport: { width: 2016, height: 1139 } });
    const run = { id: "qa", version: 3,
        fileName: "QA.png", mimeType: "image/png", status: review ? "needs_review" : "reviewed", sourceAvailable: true,
        draft: { vendorName: { value: "QA vendor" }, currency: { value: "USD" }, invoiceNumber: { value: "QA-42" }, total: { value: 125 }, lines: [{ id: "line-1", partNumber: { value: "QA rotor" }, description: { value: "Rotor" }, unitOfMeasure: { value: "ea" }, unitPrice: { value: 62.5 }, quantity: { value: 1 }, lineTotal: { value: 125 } }] },
    };
    await page.route("**/invoice-extractions/qa", route => route.fulfill({ json: { run } }));
    if (review) await page.route("**/invoice-extractions/qa/review", route => route.fulfill({ json: { run: {
        ...run, version: 4, status: "reviewed", draft: { ...route.request().postDataJSON().reviewedDraft, invoiceNumber: { value: "QA-43" }, vendorName: { value: "QA returned supplier" } },
    } } }));
    await page.route("**/invoice-extractions/qa/source", route => route.fulfill({
        contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
    }));
    await page.goto(base + "/?mode=purchases&role=admin&bill" + (review ? "&review" : ""));
    await page.getByText("QA-42").waitFor({ timeout: 5000 });
    return page;
}

test("supplier bill stays centered and distinct on wide and narrow panes", async t => {
    const page = await openBill();
    t.after(() => page.close());
    for (const width of [2016, 1366, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const layout = await page.getByRole("article").evaluate(sheet => {
            const pane = sheet.closest(".purchasing-split-pane");
            const rect = sheet.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
            return { width: rect.width, height:rect.height, bottomOverflow:sheet.scrollHeight - sheet.clientHeight, left: rect.left - bounds.left, right: bounds.right - rect.right,
                paper: getComputedStyle(sheet).backgroundColor, surround: getComputedStyle(pane).backgroundColor,
                overflow: sheet.scrollWidth - sheet.clientWidth };
        });
        await page.screenshot({ path: join(artifacts, "bill-" + width + ".png") });
        assert.ok(layout.height > layout.width && layout.bottomOverflow <= 1, JSON.stringify(layout));
        assert.ok(layout.width <= 540 && layout.width > 220 && layout.overflow <= 1, JSON.stringify(layout));
        assert.ok(Math.abs(layout.left - layout.right) < 3 && layout.left >= (width === 2016 ? 40 : 8), JSON.stringify(layout));
        assert.notEqual(layout.paper, layout.surround);
    }
});

test("View original shows uploaded image in place and returns to invoice", async t => {
    const page = await openBill();
    t.after(() => page.context().close());
    const url = page.url();
    await page.getByText("View original").click();
    const image = page.getByRole("article").getByRole("img", { name: /QA.png/ });
    await image.waitFor({ timeout: 2500 });
    await image.evaluate(img => img.decode());
    assert.equal(page.context().pages().length, 1);
    assert.equal(page.url(), url);
    await page.getByRole("button", { name: "Back to invoice" }).click();
    assert.equal(await image.count(), 0);
    assert.ok(await page.getByText("125.00").first().isVisible());
});

test("purchase order and unlinked state stay centered as divider moves", async t => {
    for (const state of ["po", "unlinked"]) {
        const page = await browser.newPage({ viewport: { width: 2016, height: 1139 } });
        t.after(() => page.close());
        await page.goto(base + "/?mode=purchases&role=admin&bill&" + state);
        const divider = page.getByRole("separator", { name: "Resize purchasing panes" });
        const left = state === "po" ? ".purchasing-inline-detail .purchase-order-document" : ".purchasing-pair-state";
        for (const key of ["Home", "End"]) {
            await divider.press(key);
            for (const selector of [left, ".inbound-invoice-document article"]) {
                const layout = await page.locator(selector).evaluate(el => {
                    const pane = el.closest(".purchasing-split-pane");
                    const r = el.getBoundingClientRect(), p = pane.getBoundingClientRect();
                    return { width: r.width, height: r.height, left: r.left-p.left, right: p.right-r.right,
                        paper: getComputedStyle(el).backgroundColor, surround: getComputedStyle(pane).backgroundColor };
                });
                assert.ok(layout.width <= 540 && Math.abs(layout.left-layout.right) < 3 && layout.left >= 8, JSON.stringify(layout));
                if (selector !== ".purchasing-pair-state") assert.ok(layout.height > layout.width, JSON.stringify(layout));
                assert.notEqual(layout.paper, layout.surround);
            }
        }
    }
});

test("Review invoice edits the same purchasing document and only posts approval", async t => {
    const page = await openBill(true);
    t.after(() => page.close());
    page.setDefaultTimeout(3500);
    const writes = [];
    page.on("request", request => {
        if (request.method() !== "GET") writes.push(request);
    });
    const article = page.locator(".purchasing-split-pane article");
    const original = await article.elementHandle();
    const action = name => article.getByRole("button", { name, exact: true }).click();
    const field = name => article.getByLabel(name, { exact: true });
    await action("Review invoice");
    assert.equal(await page.evaluate(() => Boolean(window.openedInvoice)), false, "Review opened a separate invoice workspace");
    assert.ok(await original.evaluate(node => node.isConnected));
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.screenshot({ path: join(artifacts, "inline-review-desktop.png") });
    await field("Supplier").fill("Discard me");
    await action("Cancel");
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await action("Review invoice");
    assert.equal(await field("Supplier").inputValue(), "QA vendor");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(artifacts, "inline-review-narrow.png") });
    await field("Supplier").fill("QA corrected supplier");
    await field("Invoice number").fill("QA-43");
    await field("Quantity line 1").fill("2");
    assert.ok(await article.evaluate(sheet => sheet.scrollWidth <= sheet.clientWidth + 1));
    await action("View original");
    await article.getByRole("img", { name: /QA.png/ }).waitFor();
    await action("Back to invoice");
    assert.equal(await field("Quantity line 1").inputValue(), "2");
    assert.equal(writes.length, 0);
    await action("Approve review");
    await article.getByText("Reviewed", { exact: true }).waitFor();
    assert.ok(await article.getByText("QA returned supplier").isVisible());
    assert.equal(await field("Supplier").count(), 0);
    assert.deepEqual(writes.map(req => [req.method(), new URL(req.url()).pathname]), [["POST", "/api/office/invoice-extractions/qa/review"]]);
    const { expectedVersion, idempotencyKey, reviewedDraft } = writes[0].postDataJSON();
    assert.equal(expectedVersion, 3);
    assert.ok(idempotencyKey);
    assert.equal(reviewedDraft.vendorName.value, "QA corrected supplier");
    assert.equal(reviewedDraft.invoiceNumber.value, "QA-43");
    assert.equal(Number(reviewedDraft.lines[0].quantity.value), 2);
});
