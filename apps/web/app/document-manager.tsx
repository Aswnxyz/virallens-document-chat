"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CheckCircle2, CircleAlert, Download, FileText, History, LoaderCircle, RefreshCw,
  Trash2, UploadCloud, X,
} from "lucide-react";
import type { DocumentSummary, DocumentVersion } from "../../../packages/shared/src/g1";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits";
import { api, ApiError, documentFileUrl, errorMessage, post, upload } from "./client";

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
const formatSize = (bytes: number) => bytes >= 1_048_576
  ? `${(bytes / 1_048_576).toFixed(1)} MiB`
  : `${Math.max(1, Math.ceil(bytes / 1024))} KiB`;

export default function DocumentManager({ document, onClose, onChange, onDeleted }: {
  document: DocumentSummary; onClose: () => void; onChange: () => void; onDeleted: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<{ file: File; version: string } | null>(null);
  const [operation, setOperation] = useState<"replace" | "retry" | "delete">();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const path = "/documents/" + document.id;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); request.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = Date.now();
    async function load() {
      try {
        const items = await api<DocumentVersion[]>(path + "/versions", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setVersions(items);
        if (items[0]?.state === "pending") timer = setTimeout(load, Date.now() - start > 60_000 ? 5000 : 2000);
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, refresh]);

  const latest = versions.find((version) => version.current);
  const selectedVersion = selection?.version;
  const changed = Boolean(selectedVersion && latest && latest.versionId !== selectedVersion);
  function select(file: File | undefined, version: string) {
    setSelection(file ? { file, version } : null);
    setError("");
    setNotice("");
  }
  async function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || operation || changed) return;
    if (selection.file.size > MAX_PDF_BYTES) { setError(errorMessage("PDF_TOO_LARGE")); return; }
    const controller = new AbortController();
    request.current = controller;
    setOperation("replace");
    setError("");
    setNotice("");
    setProgress(null);
    try {
      await upload(selection.file, setProgress, controller.signal, { documentId: document.id, expectedLatestVersionId: selection.version });
      setSelection(null);
      if (fileInput.current) fileInput.current.value = "";
      setNotice("Replacement accepted. Existing chats are now read-only.");
      reload();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause));
        if (cause instanceof ApiError && cause.code === "STALE_DOCUMENT_VERSION") reload();
      }
    } finally { if (!controller.signal.aborted) setOperation(undefined); }
  }
  function reload() {
    setRefresh((value) => value + 1);
    onChange();
  }
  async function retry(version: string) {
    if (operation) return;
    setOperation("retry");
    setError("");
    setNotice("");
    try {
      await post(path + "/versions/" + version + "/retry");
      setNotice("Processing retry queued.");
      reload();
    } catch (cause) { setError(errorMessage(cause)); reload(); }
    finally { setOperation(undefined); }
  }
  async function remove() {
    if (operation) return;
    setOperation("delete");
    setError("");
    try {
      await api(path, { method: "DELETE" });
      onDeleted();
    } catch (cause) { setError(errorMessage(cause)); setOperation(undefined); }
  }

  return <dialog ref={dialog} className="modal document-manager" aria-labelledby="document-manager-title"
    onCancel={(event) => { event.preventDefault(); if (!operation) onClose(); }}>
    <header className="modal-head manager-head">
      <div className="manager-title">
        <span className="file-icon-block" aria-hidden="true"><FileText size={19} /></span>
        <div><p className="eyebrow">Document details</p><h2 id="document-manager-title">{document.title}</h2>
          <p className="metadata">{document.filename} · v{document.number}</p></div>
      </div>
      <button className="icon-button" aria-label="Close" disabled={Boolean(operation)} onClick={onClose}><X size={18} /></button>
    </header>
    <div className="modal-body">
      {error && <p className="form-alert" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
      {notice && <p className="form-success" role="status"><CheckCircle2 size={16} aria-hidden="true" />{notice}</p>}
      {latest && <>
        <div className="manager-summary">
          <div><span className="summary-label">Current version</span><strong>Version {latest.number}</strong></div>
          <span className={"status " + latest.state}>
            {latest.state === "ready" ? <CheckCircle2 size={14} aria-hidden="true" /> : latest.state === "failed" ? <CircleAlert size={14} aria-hidden="true" /> : <LoaderCircle className="spin" size={14} aria-hidden="true" />}
            {latest.status}
          </span>
          <div className="summary-meta"><span>{latest.pageCount ? `${latest.pageCount} pages` : "Pages pending"}</span><span>{formatSize(latest.byteCount)}</span><span>{formatDate(latest.createdAt)}</span></div>
        </div>
        <section className="manager-section" aria-labelledby="replace-title">
          <div className="manager-section-head"><span className="manager-section-icon"><UploadCloud size={16} aria-hidden="true" /></span>
            <div><h3 id="replace-title">Replace PDF</h3><p>Replacement removes the previous version from new answers immediately. Existing chats keep their original citations and become read-only.</p></div></div>
          {versions.length >= 5 ? <p className="manager-limit">Five of five versions retained. This document has reached its replacement limit.</p> :
            <form className="replace-form" onSubmit={replace}>
              <label className="sr-only" htmlFor="replacement-pdf">Replacement PDF</label>
              <input ref={fileInput} id="replacement-pdf" className="sr-only" type="file" accept=".pdf,application/pdf" tabIndex={-1} disabled={Boolean(operation)}
                onChange={(event) => { const file = event.target.files?.[0]; if (latest) select(file, latest.versionId); }} />
              <div className="file-pick-row">
                <button type="button" className="secondary file-pick-button" disabled={Boolean(operation)} onClick={() => fileInput.current?.click()}>
                  <UploadCloud size={15} aria-hidden="true" /> Choose replacement PDF</button>
                <span className="file-pick-name">{selection ? `${selection.file.name} · ${formatSize(selection.file.size)}` : "No file selected"}</span>
              </div>
              {changed && <p className="form-alert" role="alert"><CircleAlert size={16} aria-hidden="true" />The current version changed. Select the PDF again to replace the version shown below.</p>}
              <button className="primary replace-submit" disabled={!selection || changed || Boolean(operation)}>
                {operation === "replace" ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                {operation === "replace" ? "Replacing…" : "Replace PDF"}
              </button>
              {operation === "replace" && <div className="replace-progress">
                <div className="progress-track" role="progressbar" aria-label="Replacement transfer" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined}>
                  <span style={{ width: progress === null ? "38%" : `${progress}%` }} className={progress === null ? "indeterminate" : ""} /></div>
                <span>{progress === 100 ? "Waiting for upload acceptance…" : progress === null ? "Preparing replacement…" : `Uploading ${Math.round(progress)}%`}</span>
              </div>}
            </form>}
        </section>
        <section className="manager-section" aria-labelledby="version-history-title">
          <div className="manager-section-head"><span className="manager-section-icon"><History size={16} aria-hidden="true" /></span>
            <div><h3 id="version-history-title">Version history</h3><p>Retained originals remain available from saved citations.</p></div></div>
          <ul className="version-history">
            {versions.map((version) => <li key={version.versionId}>
              <div className="version-row">
                <div className="version-name"><strong>Version {version.number}{version.current ? " · Current" : ""}</strong>
                  <span className={"status " + version.state}>{version.state === "ready" ? <CheckCircle2 size={13} aria-hidden="true" /> : version.state === "failed" ? <CircleAlert size={13} aria-hidden="true" /> : <LoaderCircle className="spin" size={13} aria-hidden="true" />}{version.status}</span></div>
                <p className="metadata">{version.filename} · {formatDate(version.createdAt)}{version.pageCount ? " · " + version.pageCount + " pages" : ""}</p>
                {version.errorCode && <p className="error-text">{errorMessage(version.errorCode)}</p>}
                <div className="version-actions">
                  {version.current && version.state === "ready" && <a className="text-button" href={documentFileUrl(document.id, version.versionId)}><Download size={13} aria-hidden="true" /> Download current PDF</a>}
                  {version.canRetry && <button className="text-button" disabled={Boolean(operation)}
                    onClick={() => void retry(version.versionId)}>{operation === "retry" ? "Retrying…" : "Retry processing"}</button>}
                </div>
              </div>
            </li>)}
          </ul>
        </section>
      </>}
      {confirmDelete ? <section className="danger-zone" aria-labelledby="delete-title">
        <div className="danger-zone-head"><span className="danger-icon"><Trash2 size={17} aria-hidden="true" /></span>
          <div><h3 id="delete-title">Delete this document?</h3><p>All versions, original PDFs, and chats that used this document will be deleted from the workspace. This cannot be undone.</p></div></div>
        <div className="danger-actions">
          <button className="secondary" disabled={Boolean(operation)} onClick={() => setConfirmDelete(false)}>Cancel</button>
          <button className="danger-button" disabled={Boolean(operation)} onClick={() => void remove()}>
            {operation === "delete" ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
            {operation === "delete" ? "Deleting…" : "Delete document"}
          </button>
        </div>
      </section> : <div className="delete-row"><button className="text-button danger-link" disabled={Boolean(operation)} onClick={() => setConfirmDelete(true)}>
        <Trash2 size={14} aria-hidden="true" /> Delete document…</button></div>}
    </div>
  </dialog>;
}
