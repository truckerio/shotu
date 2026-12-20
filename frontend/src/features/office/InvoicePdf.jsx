import { useEffect, useRef, useState } from "react";

// Keep the library and its same-origin worker out of the image preview path.
async function openPdf(sourceUrl) {
  const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
  GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
  return getDocument({ url: sourceUrl, useWasm: false });
}

export function InvoicePdf({ sourceUrl, fileName }) {
  const canvas = useRef(null);
  const [pdf, setPdf] = useState(null);
  const [number, setNumber] = useState(1);
  const [rendered, setRendered] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let task;
    openPdf(sourceUrl).then(async loading => {
      if (!active) return loading.destroy();
      task = loading;
      const document = await task.promise;
      if (active) setPdf(document);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      task?.destroy();
    };
  }, [sourceUrl]);

  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let render;
    pdf.getPage(number).then(async page => {
      if (!active) return;
      const size = page.getViewport({ scale: 1 });
      // Bound memory for oversized scans. Only the current page has a canvas.
      const viewport = page.getViewport({ scale: 2400 / Math.max(size.width, size.height) });
      const target = canvas.current;
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      render = page.render({ canvas: target, viewport });
      await render.promise;
      page.cleanup();
      if (active) setRendered(number);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      render?.cancel();
    };
  }, [pdf, number]);

  if (failed) return <p role="alert">Could not display this PDF. Download the original to view it.</p>;
  const loading = rendered !== number;
  return <>
    {pdf?.numPages > 1 && <nav aria-label="PDF pages" className="invoice-pdf-pages">
      <button type="button" disabled={loading || number === 1} onClick={() => setNumber(number - 1)}>Previous page</button>
      <span aria-live="polite">{number} / {pdf.numPages}</span>
      <button type="button" disabled={loading || number === pdf.numPages} onClick={() => setNumber(number + 1)}>Next page</button>
    </nav>}
    {loading && <p role="status">Loading PDF…</p>}
    <canvas ref={canvas} hidden={loading} role="img" aria-label={`${fileName}, page ${number}`} />
  </>;
}
