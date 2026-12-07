import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = buildSync({ stdin: { contents: `
import React from 'react'; import { createRoot } from 'react-dom/client';
import { useWorkorderCustomerDocuments } from './useWorkorderCustomerDocuments.js';
function App() { const d = useWorkorderCustomerDocuments({ companyId:'c', locationId:'l', workorderId:'w', workorderVersion:1 });
return <><div data-testid="financial">{d.currentFinancialProjection?.total || "none"}</div><div data-testid="selected">{d.projection?.type || 'loading'}</div><button onClick={() => d.selectIssuedDocument('estimate')}>Estimate</button><button onClick={() => d.selectIssuedDocument('invoice')}>Invoice</button></>; }
createRoot(document.getElementById('root')).render(<App/>);`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader:'jsx' }, bundle:true, write:false, platform:'browser', format:'esm', jsx:'automatic', logLevel:'silent', define:{'process.env.NODE_ENV':'"test"'} });

for (const terminal of [false, true]) test(`issued invoice remains selectable; terminal=${terminal} is excluded from current totals`, async () => {
  const server = createServer((req,res) => {
    if (req.url.startsWith('/api/')) { res.setHeader('content-type','application/json'); res.end(JSON.stringify({workorderId:'w', documents:{estimate:{id:'est',snapshot:{type:'estimate'}},invoice:{id:'inv',response:{status:terminal?'voided':'not_applicable'},snapshot:{type:'invoice',financialFingerprint:'issued',total:'107'}}}})); }
    else if (req.url === '/app.js') { res.setHeader('content-type','text/javascript'); res.end(outputFiles[0].contents); }
    else { res.setHeader('content-type','text/html'); res.end('<div id="root"></div><script type="module" src="/app.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch({headless:true});
  try { const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('invoice', {exact:true}).waitFor({timeout:3000});
    assert.equal(await page.getByTestId('financial').textContent(),terminal?'none':'107');
    await page.getByRole('button',{name:'Estimate'}).click(); assert.equal(await page.getByTestId('selected').textContent(),'estimate');
    await page.getByRole('button',{name:'Invoice'}).click(); assert.equal(await page.getByTestId('selected').textContent(),'invoice');
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
