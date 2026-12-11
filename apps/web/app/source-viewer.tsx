"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import type { Citation } from "../../../packages/shared/src/g1";
import { pdfUrl } from "./client";

export default function SourceViewer({ chat, citation, onClose, onUnavailable }: {
  chat: string; citation: Citation; onClose: () => void; onUnavailable: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [modal, setModal] = useState(false);
  useEffect(() => {
    const query = matchMedia("(max-width: 1439px)");
    const sync = () => setModal(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    const element = dialog.current;
    if (modal && element && !element.open) element.showModal();
    close.current?.focus();
    return () => { if (element?.open) element.close(); };
  }, [modal]);
  const content = <>
    <header className="source-head">
      <div><h2 id="source-title">Original source</h2><p className="filename">{citation.filename}</p>
        <p className="metadata">{citation.historical ? "Historical version " : "Version "}{citation.version} · Cited page {citation.page}</p></div>
      <button ref={close} className="icon-button" onClick={onClose} aria-label="Back to chat"><X size={20} /><span className="source-back">Back to chat</span></button>
    </header>
    <section className="source-excerpt" tabIndex={0} aria-labelledby="source-excerpt-title">
      <h3 id="source-excerpt-title">Exact excerpt</h3><blockquote>{citation.quote}</blockquote>
    </section>
    <PdfPage key={citation.id} chat={chat} citation={citation} onUnavailable={onUnavailable} />
  </>;
  return modal
    ? <dialog ref={dialog} className="source-modal" aria-labelledby="source-title"
        onCancel={(event) => { event.preventDefault(); onClose(); }}>{content}</dialog>
    : <aside className="source-inline" aria-labelledby="source-title"
        onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>{content}</aside>;
}

function PdfPage({ chat, citation, onUnavailable }: { chat: string; citation: Citation; onUnavailable: () => void }) {
  const frame = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(citation.page);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [painted, setPainted] = useState(false);

  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(0, box.clientWidth - 24)));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let job: PDFDocumentLoadingTask | undefined;
    async function load() {
      const [pdf, response] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        fetch(pdfUrl(chat, citation.id), { signal: controller.signal }),
      ]);
      if (response.status === 404) { if (!controller.signal.aborted) onUnavailable(); return; }
      if (!response.ok) throw new Error();
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      pdf.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
      job = pdf.getDocument({ data: bytes, enableXfa: false, useWasm: false });
      const document = await job.promise;
      if (!controller.signal.aborted) setDoc(document);
    }
    void load().catch(() => { if (!controller.signal.aborted) setError("The original PDF could not be opened."); });
    return () => { controller.abort(); void job?.destroy().catch(() => {}); };
  }, [chat, citation.id, retry, onUnavailable]);

  useEffect(() => {
    if (!doc || !width || !canvas.current) return;
    const surface = canvas.current;
    let cancelled = false;
    let render: RenderTask | undefined;
    async function paint(document: PDFDocumentProxy) {
      const current = await document.getPage(page);
      if (cancelled) return;
      const fitted = current.getViewport({ scale: 1 });
      const viewport = current.getViewport({ scale: width / fitted.width * zoom });
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12_000_000 / (viewport.width * viewport.height)));
      surface.width = Math.ceil(viewport.width * dpr);
      surface.height = Math.ceil(viewport.height * dpr);
      surface.style.width = viewport.width + "px";
      surface.style.height = viewport.height + "px";
      render = current.render({ canvas: surface, viewport, transform: [dpr, 0, 0, dpr, 0, 0] });
      await render.promise;
      if (!cancelled) setPainted(true);
    }
    void paint(doc).catch(() => { if (!cancelled) setError("This page could not be rendered."); });
    return () => { cancelled = true; render?.cancel(); };
  }, [doc, page, width, zoom]);

  return <>
    <div className="pdf-tools" aria-label="Page controls">
      <button className="icon-button" aria-label="Previous page" disabled={!doc || page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
      <span className="metadata">Page {page}{doc ? ` of ${doc.numPages}` : ""}</span>
      <button className="icon-button" aria-label="Next page" disabled={!doc || page >= doc.numPages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
      <span className="grow" />
      <button className="icon-button" aria-label="Zoom out" disabled={!doc || zoom <= 0.75} onClick={() => setZoom(zoom - 0.25)}><Minus size={16} /></button>
      <span className="metadata">{zoom * 100}%</span>
      <button className="icon-button" aria-label="Zoom in" disabled={!doc || zoom >= 2} onClick={() => setZoom(zoom + 0.25)}><Plus size={16} /></button>
    </div>
    <section className="pdf-frame" ref={frame} tabIndex={0} aria-label="Original PDF page">
      {error ? <div role="alert" className="notice">{error}{" "}
        <button className="text-button" onClick={() => { setError(""); setPainted(false); setDoc(null); setRetry(retry + 1); }}>Retry</button></div>
        : !painted && <p role="status" className="notice">Loading original page…</p>}
      <canvas ref={canvas} hidden={!painted || Boolean(error)} role="img" aria-label={`${citation.filename}, page ${page}`} />
    </section>
  </>;
}
