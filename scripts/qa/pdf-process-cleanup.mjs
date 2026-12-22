// Run in the isolated Linux image with the deployed start command. Each PDF
// starts Chromium, whose helpers may outlive the process Node waits for.
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createHtmlToPdfRenderer } from './html-to-pdf.js';

async function zombies() {
  let count = 0;
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = await readFile('/proc/' + name + '/status', 'utf8');
      if (/^State:\s+Z/m.test(status)) count++;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    }
  }
  return count;
}

const render = createHtmlToPdfRenderer({ tempDir: '/tmp' });
const before = await zombies();
for (let n = 1; n <= 5; n++) {
  await writeFile('/tmp/input.html', '<p>QA invoice ' + n + '</p>');
  await render('/tmp/input.html', '/tmp/receipt-' + n + '.pdf');
}
for (let n = 0; n < 20 && await zombies() > before; n++) await delay(100);
assert.equal(await zombies(), before, 'Repeated PDF exports must not accumulate orphaned Chromium processes');
