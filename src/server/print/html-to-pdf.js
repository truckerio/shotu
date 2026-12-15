import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function chromeExecutable() {
  return [process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean).find(candidate => existsSync(candidate)) || 'google-chrome';
}

const FLAGS = ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-extensions',
  '--disable-background-networking', '--disable-component-update', '--disable-dev-shm-usage',
  '--disable-sync', '--noerrdialogs', '--no-first-run', '--no-default-browser-check',
  '--run-all-compositor-stages-before-draw', '--print-to-pdf-no-header', '--no-pdf-header-footer'];

// Dec 14 local full-suite load measured a valid original-report render at
// 18.264s. Allow 30s per process and four process budgets of queue wait, while
// retaining one active process, eight pending requests, and no automatic retries.
// Process success alone does not mean Chrome wrote a PDF. Keep this contract
// shared by every document/export writer, including the real-Chrome tests.
export function createHtmlToPdfRenderer({ tempDir, executable, execFileImpl = execFile,
  timeoutMs = 30_000, maxPending = 8, queueWaitMs = 120_000, remove = rm, logger = event => console.warn(JSON.stringify(event)) } = {}) {
  // One factory serves all PDF consumers in the server process. Bound both
  // Chrome startup contention and pending work; queue time never uses render time.
  let active = false;
  const pending = [];
  function queueFailure(reason, queuedAt) {
    const error = new Error('PDF generation failed.');
    error.code = 'PDF_RENDER_FAILED';
    error.diagnostics = { type:'pdf_render_failed', reason, outputStatus:'not_started',
      timedOut:false, exitCode:null, signal:null, queuedMs:Date.now()-queuedAt };
    try { logger(error.diagnostics); } catch {}
    return error;
  }
  function acquire() {
    if (!active) { active=true; return Promise.resolve(); }
    const queuedAt=Date.now();
    if (pending.length >= maxPending) return Promise.reject(queueFailure('queue_full', queuedAt));
    return new Promise((resolve, reject) => {
      const entry={resolve};
      entry.timer=setTimeout(() => {
        const index=pending.indexOf(entry);
        if (index !== -1) pending.splice(index,1);
        reject(queueFailure('queue_wait_timeout', queuedAt));
      }, queueWaitMs);
      pending.push(entry);
    });
  }
  function release() {
    const next=pending.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); }
    else active=false;
  }
  async function renderActive(htmlPath, pdfPath) {
    const started = Date.now();
    let profile, outputWorkspace, stagedPdf, failure;
    const diagnostics = { type:'pdf_render_failed', exitCode:null, signal:null, timedOut:false,
      outputStatus:'unchecked', stdoutBytes:0, stderrBytes:0, cleanupFailed:false };
    try {
      await mkdir(tempDir, { recursive:true });
      profile = await mkdtemp(join(tempDir, 'chrome-'));
      // Stage next to the destination so publication is atomic even when the
      // profile/temp directory lives on a different filesystem.
      outputWorkspace = await mkdtemp(join(dirname(pdfPath), '.pdf-render-'));
      stagedPdf = join(outputWorkspace, 'document.pdf');
      const processStarted=Date.now();
      const result = await new Promise(resolve => {
        let child;
        child=execFileImpl(executable || chromeExecutable(), [...FLAGS, `--user-data-dir=${profile}`,
          `--print-to-pdf=${stagedPdf}`, pathToFileURL(htmlPath).href],
        { windowsHide:true, timeout:timeoutMs }, (error, stdout, stderr) => resolve({ error, stdout, stderr, killed:Boolean(child?.killed) }));
      });
      diagnostics.exitCode = typeof result.error?.code === 'number' ? result.error.code : result.error ? null : 0;
      diagnostics.signal = ['SIGTERM','SIGKILL','SIGABRT','SIGSEGV','SIGINT'].includes(result.error?.signal) ? result.error.signal : null;
      // Chrome can handle the deadline SIGTERM and exit zero: callback error
      // is then null, while the returned ChildProcess still records killed=true.
      diagnostics.timedOut = Boolean(result.killed && Date.now()-processStarted >= timeoutMs);
      diagnostics.stdoutBytes = Buffer.byteLength(result.stdout || '');
      diagnostics.stderrBytes = Buffer.byteLength(result.stderr || '');
      // Classify useful Chrome diagnostics without logging paths or HTML/customer data.
      diagnostics.writeFailed = /Failed to write file/i.test(result.stderr || '');
      let bytes;
      try { bytes = await readFile(stagedPdf); }
      catch (error) { diagnostics.outputStatus=error.code === 'ENOENT' ? 'missing' : 'unreadable'; throw error; }
      diagnostics.outputStatus = bytes.subarray(0,5).toString() === '%PDF-' && /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1')) ? 'valid' : 'invalid';
      // A complete PDF may already be on disk when deadline shutdown occurs.
      // Accept that verified output, while retaining failures unrelated to the
      // deadline (including a nonzero exit even when it left valid bytes).
      const deadlineShutdown = diagnostics.timedOut && result.error?.code == null &&
        (!result.error || result.error.signal === 'SIGTERM');
      if ((result.error && !deadlineShutdown) || diagnostics.outputStatus !== 'valid') throw new Error('render failed');
    } catch {
      failure = new Error('PDF generation failed.');
      failure.code = 'PDF_RENDER_FAILED';
      failure.diagnostics = diagnostics;
    } finally {
      if (profile) {
        try { await remove(profile, { recursive:true, force:true }); }
        catch { diagnostics.cleanupFailed=true; }
      }
      if (!failure) {
        try { await rename(stagedPdf, pdfPath); }
        catch {
          diagnostics.outputStatus='publish_failed';
          failure=new Error('PDF generation failed.'); failure.code='PDF_RENDER_FAILED'; failure.diagnostics=diagnostics;
        }
      }
      if (outputWorkspace) {
        try { await remove(outputWorkspace, { recursive:true, force:true }); }
        catch { diagnostics.cleanupFailed=true; }
      }
    }
    if (failure) {
      diagnostics.durationMs=Date.now()-started;
      try { logger(diagnostics); } catch { /* Logging must preserve the renderer error. */ }
      throw failure;
    }
    if (diagnostics.timedOut) {
      try { logger({ ...diagnostics, type:'pdf_render_deadline_completed', durationMs:Date.now()-started }); } catch {}
    }
    if (diagnostics.cleanupFailed) {
      try { logger({ ...diagnostics, type:'pdf_render_cleanup_failed', durationMs:Date.now()-started }); } catch {}
    }
  }
  return async function renderHtmlToPdf(htmlPath, pdfPath) {
    await acquire();
    try { return await renderActive(htmlPath, pdfPath); }
    finally { release(); }
  };
}
