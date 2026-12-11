"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DocumentSummary, DocumentVersion } from "../../../packages/shared/src/g1";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits";
import { api, ApiError, documentFileUrl, errorMessage, post, upload } from "./client";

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

  return <dialog ref={dialog} className="scope-dialog document-manager" aria-labelledby="document-manager-title"
    onCancel={(event) => { event.preventDefault(); if (!operation) onClose(); }}>
    <div className="stack">
      <div className="row between"><h2 id="document-manager-title">{document.title}</h2>
        <button className="secondary" autoFocus disabled={Boolean(operation)} onClick={onClose}>Close</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="muted" role="status">{notice}</p>}
      {latest && <>
        <section className="stack" aria-labelledby="replace-title">
          <h3 id="replace-title">Replace PDF</h3>
          <p className="muted">Replacement removes the previous version from new answers immediately. Existing chats keep their original citations and become read-only.</p>
          {versions.length >= 5 ? <p className="muted">Five of five versions retained. This document has reached its replacement limit.</p> :
            <form className="stack" onSubmit={replace}>
              <label htmlFor="replacement-pdf">Replacement PDF</label>
              <input ref={fileInput} id="replacement-pdf" type="file" accept=".pdf,application/pdf" disabled={Boolean(operation)}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  setSelection(file ? { file, version: latest.versionId } : null);
                }} />
              {changed && <p className="error" role="alert">The current version changed. Select the PDF again to replace the version shown below.</p>}
              <button className="secondary" disabled={!selection || changed || Boolean(operation)}>
                {operation === "replace" ? "Replacing…" : "Replace PDF"}
              </button>
              {operation === "replace" && <div><progress aria-label="Replacement transfer" value={progress ?? undefined} max={100} />
                {progress === 100 && <p role="status">Waiting for upload acceptance…</p>}</div>}
            </form>}
        </section>
        <section aria-labelledby="version-history-title">
          <h3 id="version-history-title">Version history</h3>
          <ul className="version-history">
            {versions.map((version) => <li key={version.versionId}>
              <div><strong>Version {version.number}{version.current ? " · Current" : ""}</strong>
                <span className={"status " + version.state}>{version.status}</span></div>
              <p className="metadata">{version.filename} · {new Date(version.createdAt).toLocaleDateString()}
                {version.pageCount ? " · " + version.pageCount + " pages" : ""}</p>
              {version.errorCode && <p className="error-text">{errorMessage(version.errorCode)}</p>}
              {version.current && version.state === "ready" && <a className="text-button" href={documentFileUrl(document.id, version.versionId)}>Download current PDF</a>}
              {version.canRetry && <button className="text-button" disabled={Boolean(operation)}
                onClick={() => void retry(version.versionId)}>{operation === "retry" ? "Retrying…" : "Retry processing"}</button>}
            </li>)}
          </ul>
        </section>
      </>}
      {confirmDelete ? <section className="stack danger-zone" aria-labelledby="delete-title">
        <h3 id="delete-title">Delete this document?</h3>
        <p>All versions, original PDFs, and chats that used this document will be deleted from the workspace.</p>
        <div className="row justify-end">
          <button className="secondary" disabled={Boolean(operation)} onClick={() => setConfirmDelete(false)}>Cancel</button>
          <button className="secondary error-text" disabled={Boolean(operation)} onClick={() => void remove()}>
            {operation === "delete" ? "Deleting…" : "Delete document"}
          </button>
        </div>
      </section> : <button className="text-button error-text" disabled={Boolean(operation)} onClick={() => setConfirmDelete(true)}>Delete document…</button>}
    </div>
  </dialog>;
}
