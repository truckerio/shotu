import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import ExcelJS from 'exceljs';
import { closePool } from '../../db/pool.js';
import * as askRepo from '../../db/repositories/ask.repo.js';
import { handleAskApi } from '../../routes/ask.routes.js';
import { currentAskContext } from './ask-access.js';

const endpoint = '/api/ask/shared-reports';
const url = process.env.ASK_TEST_DATABASE_URL;
function disposable() {
  try {
    const target = new URL(url);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)
      && /^\/ask_build_test_[a-f0-9]{32}$/.test(target.pathname)
      && url === process.env.DATABASE_URL;
  } catch {
    return false;
  }
}

test('shared report access, Ask version changes, and revocation use current staff permissions', { skip: !disposable() }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  const mail = [];
  let failRefresh = false;
  const dependencies = {
    pool,
    now() {
      if (failRefresh) throw new Error('QA report refresh failed after save');
      return new Date();
    },
    mailer: {
      enabled: true,
      async send(message) {
        mail.push(message);
        return { accepted: [message.to] };
      },
    },
    baseURL: 'https://reports.example.test',
    interpret: async ({ question, previousPlan }) => ({
      metrics: ['workorder_count'],
      groupBy: ['day'],
      entitySearch: question.includes('Extra Reports Yard') ? [{ kind: 'location', text: 'Extra Reports Yard' }] : [],
      period: previousPlan.period,
    }),
    async renderHtmlToPdf(input, output) {
      assert.match(await readFile(input, 'utf8'), /2026-12-14/);
      await writeFile(output, '%PDF-1.4\n%%EOF\n');
    },
  };

  async function request(actor, method, path, body) {
    const result = {};
    const res = {
      setHeader() {},
      writeHead(status, headers) { Object.assign(result, { status, headers }); },
      end(content) { result.bytes = content; },
    };
    const matched = await handleAskApi({ method }, res, new URL(path, 'http://localhost'), {
      requestContext: actor,
      readBody: async () => body,
      sendJson(_res, status, json) { Object.assign(result, { status, body: json }); },
    }, dependencies);
    assert.equal(matched, true, `${method} ${path} was not handled`);
    return result;
  }

  async function success(actor, method, path, body) {
    const result = await request(actor, method, path, body);
    assert.ok([200, 201, 204].includes(result.status), JSON.stringify(result));
    return result.body;
  }

  try {
    const company = (await pool.query('select id from companies limit 1')).rows[0].id;
    const shop = (await pool.query('insert into locations(company_id,name) values($1,$2) returning id', [company, 'Shared Reports QA'])).rows[0].id;
    async function staff(name, withShop = true, memberCompany = company) {
      const auth = randomUUID();
      const email = `report-${name}-${auth}@example.test`;
      await pool.query('insert into auth_user(id,name,email,email_verified) values($1,$2,$3,true)', [auth, name, email]);
      const id = (await pool.query('insert into user_profiles(auth_user_id,display_name) values($1,$2) returning id', [auth, name])).rows[0].id;
      await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')", [id, memberCompany]);
      if (withShop) await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)', [id, company, shop]);
      return { id, email, context: await currentAskContext(id, pool) };
    }

    const owner = await staff('owner');
    const editor = await staff('editor');
    const viewer = await staff('viewer');
    const outsider = await staff('outsider', false);
    const extraShop = (await pool.query("insert into locations(company_id,name) values($1,'Extra Reports Yard') returning id", [company])).rows[0].id;
    for (const teammate of [owner, editor]) {
      await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)', [teammate.id, company, extraShop]);
      teammate.context = await currentAskContext(teammate.id, pool);
    }
    const otherCompany = (await pool.query("insert into companies(slug,name) values($1,'Other Reports QA') returning id", ['other-' + randomUUID()])).rows[0].id;
    const outsideTenant = await staff('other-tenant', false, otherCompany);
    const conversation = await askRepo.createAskConversation(owner.id, { companyId: company, locationIds: [shop], timezone: 'UTC' }, pool);
    const source = await askRepo.enqueueAskMessage(conversation.id, owner.id, 'Private QA question', randomUUID(), null, pool);
    const claim = await askRepo.claimAskRun(pool);
    const plan = { metric: 'workorder_count', groupBy: [], filters: {}, period: { from: '2026-12-01', to: '2026-12-31' }, timezone: 'UTC', locationIds: [shop] };
    await askRepo.finishAskRun(source.id, claim.leaseToken, { type: 'report', text: 'Private QA answer', plan, report: { title: 'Shared workorder count' } }, pool);
    await pool.query('insert into operational_workorders(company_id,location_id,serial,created_by_user_id,created_at) values($1,$2,$3,$4,$5)', [company, shop, 'SHARE-' + randomUUID().slice(0, 8), owner.id, '2026-12-14T12:00:00Z']);

    const list = endpoint + '?companyId=' + company;
    assert.equal((await request(null, 'GET', list)).status, 401);
    assert.equal((await request(viewer.context, 'GET', '/api/ask/runs/' + source.id)).status, 404);
    assert.equal((await request(viewer.context, 'POST', endpoint, { runId: source.id })).status, 404);

    const { shared } = await success(owner.context, 'POST', endpoint, { runId: source.id });
    const path = endpoint + '/' + shared.id;
    assert.equal((await success(owner.context, 'POST', endpoint, { runId: source.id })).shared.id, shared.id);
    assert.equal((await request(viewer.context, 'GET', path)).status, 404);
    assert.equal((await success(editor.context, 'GET', list)).reports.length, 0);

    const access = path + '/access';
    for (const recipient of [outsider, outsideTenant]) {
      const denied = await request(owner.context, 'POST', access, { email: recipient.email, role: 'edit', notify: true });
      assert.ok([404, 422].includes(denied.status), JSON.stringify(denied));
      assert.equal((await request(recipient.context, 'GET', path)).status, 404);
    }
    assert.equal(mail.length, 0);
    await success(owner.context, 'POST', access, { email: viewer.email, role: 'view', notify: false });
    await success(owner.context, 'POST', access, { email: editor.email, role: 'edit', notify: true });
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, editor.email);
    assert.ok(mail[0].text.includes(shared.id));
    assert.ok(!mail[0].text.includes('Private QA question'));

    const listings = await success(editor.context, 'GET', list);
    assert.equal(listings.reports[0].role, 'edit');
    assert.equal(listings.reports[0].id, shared.id);
    const opened = await success(viewer.context, 'GET', path);
    assert.equal(opened.shared.role, 'view');
    assert.equal(opened.report.metrics[0].value, '1');
    assert.ok(!JSON.stringify(opened).includes('Private QA'));
    assert.ok(!Object.hasOwn(opened.shared, 'plan'));

    const question = { question: 'Group this report by day', version: opened.shared.version };
    assert.equal((await request(viewer.context, 'POST', path + '/preview', question)).status, 403);
    assert.equal((await request(editor.context, 'POST', access, { email: viewer.email, role: 'edit', notify: false })).status, 403);
    const expansion = await request(editor.context, 'POST', path + '/preview', { ...question, question: 'Show workorder count at Extra Reports Yard' });
    assert.equal(expansion.status, 200, JSON.stringify(expansion));
    assert.match(expansion.body.message, /scope|shops/i);
    assert.equal(expansion.body.previewId, undefined);
    assert.ok(!expansion.body.report, 'Sharing cannot expand beyond the original authorized report scope');
    const preview = await success(editor.context, 'POST', path + '/preview', question);
    assert.ok(preview.previewId, JSON.stringify(preview));
    assert.equal((await success(viewer.context, 'GET', path)).shared.version, question.version);
    const changes = { previewId: preview.previewId, version: question.version };
    assert.equal((await request(viewer.context, 'POST', path + '/apply', changes)).status, 403);
    const ownerPreview = await success(owner.context, 'POST', path + '/preview', question);
    const responses = await Promise.all([
      request(editor.context, 'POST', path + '/apply', changes),
      request(owner.context, 'POST', path + '/apply', { previewId: ownerPreview.previewId, version: question.version }),
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
    const applied = responses.find(response => response.status === 200).body;
    assert.equal(applied.shared.version, question.version + 1);
    assert.equal((await request(editor.context, 'POST', path + '/apply', changes)).status, 409);

    const reread = await success(viewer.context, 'GET', path);
    assert.equal(reread.shared.version, applied.shared.version);
    assert.equal(reread.report.tables[0].rows[0].day, '2026-12-14');
    const exportPath = path + '/export?format=csv&version=' + reread.shared.version;
    const exported = await request(viewer.context, 'GET', exportPath);
    assert.equal(exported.status, 200);
    assert.match(String(exported.bytes), /2026-12-14/);
    assert.equal((await request(outsider.context, 'GET', exportPath)).status, 404);
    const pdf = await request(viewer.context, 'GET', path + '/export?format=pdf&version=' + reread.shared.version);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.match(String(pdf.bytes), /^%PDF-/);
    const excelPath = path + '/export?format=xlsx&version=' + reread.shared.version;
    const excel = await request(viewer.context, 'GET', excelPath);
    assert.equal(excel.status, 200);
    assert.equal(excel.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(excel.headers['cache-control'], 'private, no-store');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(excel.bytes);
    const summary = workbook.getWorksheet('Summary').getSheetValues();
    assert.ok(summary.some(row => row[1] === 'Version' && row[2] === reread.shared.version));
    assert.ok(workbook.getWorksheet('Details').getSheetValues().some(row => row.includes('2026-12-14')));
    assert.equal((await request(null, 'GET', excelPath)).status, 401);
    assert.equal((await request(outsideTenant.context, 'GET', excelPath)).status, 404);
    assert.equal((await request(viewer.context, 'GET', path + '/export?format=xlsx&version=' + question.version)).status, 409);
    assert.equal((await success(outsider.context, 'GET', list)).reports.length, 0);

    const { versions } = await success(editor.context, 'GET', path + '/history');
    assert.deepEqual(versions.map(row => row.version).sort((a,b) => a-b), [question.version, reread.shared.version]);
    assert.ok(versions.every(row => !Object.hasOwn(row, 'plan')));
    const restore = { revision: question.version, version: reread.shared.version };
    assert.equal((await request(viewer.context, 'POST', path + '/restore', restore)).status, 403);
    const restored = await success(editor.context, 'POST', path + '/restore', restore);
    assert.equal(restored.shared.version, reread.shared.version + 1);
    assert.equal(restored.report.tables[0].rows[0].day, undefined);

    failRefresh = true;
    const savedWithoutRefresh = await success(owner.context, 'POST', path + '/restore', {
      revision: question.version, version: restored.shared.version,
    });
    assert.equal(savedWithoutRefresh.shared.version, restored.shared.version + 1);
    assert.equal(savedWithoutRefresh.report, null);
    failRefresh = false;
    assert.equal((await success(owner.context, 'GET', path)).shared.version, savedWithoutRefresh.shared.version);

    await success(owner.context, 'DELETE', access + '/' + viewer.id);
    assert.equal((await request(viewer.context, 'GET', path)).status, 404);
    assert.equal((await request(viewer.context, 'GET', exportPath)).status, 404);
    assert.equal((await request(viewer.context, 'GET', excelPath)).status, 404);
    await pool.query('update user_location_memberships set active=false where user_id=$1 and location_id=$2', [editor.id, shop]);
    assert.equal((await request(editor.context, 'GET', path)).status, 404, 'An older request context cannot retain report access');
    const freshContext = await currentAskContext(editor.id, pool);
    assert.equal((await request(freshContext, 'GET', path)).status, 404);
    assert.equal((await success(freshContext, 'GET', list)).reports.length, 0);
  } finally {
    await pool.end();
    await closePool();
  }
});
