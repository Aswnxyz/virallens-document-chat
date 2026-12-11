"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ArrowLeft, ArrowUp, BookOpen, CheckCircle2, CircleAlert, Eye, EyeOff, FileText, LoaderCircle, Menu, MessageSquare, Plus, Search, Settings, Upload } from "lucide-react";
import type { Citation, Conversation, DocumentSummary, Identity, Turn } from "../../../packages/shared/src/g1";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits";
import { api, ApiError, errorMessage, post, upload } from "./client";
import DocumentManager from "./document-manager";

const SourceViewer = dynamic(() => import("./source-viewer"), { ssr: false, loading: () => <p role="status" className="notice">Opening source…</p> });
const sections = [
  { name: "Documents", icon: FileText },
  { name: "Chats", icon: MessageSquare },
  { name: "Settings", icon: Settings },
] as const;
type Section = typeof sections[number]["name"];
type ListState = "loading" | "loaded" | "unavailable";
const sectionDescription: Record<Section, string> = {
  Documents: "Upload, organize, and manage the PDFs you chat with.",
  Chats: "Return to previous conversations and their original sources.",
  Settings: "Manage your session and review how your data is used.",
};
type ChatSummary = Pick<Conversation, "id" | "title" | "readOnly">;
const formatDate = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));
const disclosure = "Your question, shortened recent exchanges and selected excerpts may be sent to Groq. Original PDFs and embeddings stay local. Groq may retain data for reliability and abuse monitoring for up to 30 days, subject to legal exceptions.";

function Auth({ onSignIn }: { onSignIn: (user: Identity) => void }) {
  const [register, setRegister] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) alert.current?.focus(); }, [error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      onSignIn(await post<Identity>(register ? "/auth/register" : "/auth/login", {
        email: fields.get("email"), password: fields.get("password"),
      }));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }
  return <main id="main" className="auth-shell"><section className="auth-card">
    <Brand /><h1>{register ? "Create your account" : "Sign in"}</h1>
    <form onSubmit={submit} className="stack">
      <label>Email<input type="email" name="email" autoComplete="email" required maxLength={254} /></label>
      <label>Password<span className="password">
        <input type={show ? "text" : "password"} name="password" required minLength={12}
          autoComplete={register ? "new-password" : "current-password"} aria-describedby={register ? "password-help" : undefined} />
        <button className="icon-button" type="button" aria-label={show ? "Hide password" : "Show password"}
          onClick={() => setShow(!show)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </span></label>
      {register && <p id="password-help" className="muted">Use at least 12 characters.</p>}
      {error && <p ref={alert} tabIndex={-1} className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? "Please wait…" : register ? "Create account" : "Sign in"}</button>
    </form>
    <button className="text-button auth-switch" onClick={() => { setRegister(!register); setError(""); }}>
      {register ? "Already have an account? Sign in" : "New to ViralLens? Create an account"}
    </button>
  </section></main>;
}

function Brand() {
  return <span className="brand"><span className="brand-mark"><BookOpen size={18} aria-hidden="true" /></span><span className="brand-name">ViralLens</span></span>;
}

export default function Workspace() {
  const [user, setUser] = useState<Identity | null>();
  const [startupError, setStartupError] = useState("");
  const [startupRetry, setStartupRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api<Identity>("/auth/me", { signal: controller.signal }).then(setUser).catch((error) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) setUser(null);
      else setStartupError(errorMessage(error));
    });
    return () => controller.abort();
  }, [startupRetry]);
  if (startupError) return <main id="main" className="auth-shell"><div role="alert">{startupError}{" "}
    <button className="text-button" onClick={() => { setStartupError(""); setStartupRetry(startupRetry + 1); }}>Retry</button></div></main>;
  if (user === undefined) return <main id="main" className="auth-shell"><div className="startup" role="status"><Brand /><p><LoaderCircle size={16} aria-hidden="true" /> Loading workspace…</p></div></main>;
  if (!user) return <Auth onSignIn={setUser} />;
  return <SignedIn key={user.id} user={user} onSignOut={() => setUser(null)} />;
}

function SignedIn({ user, onSignOut }: { user: Identity; onSignOut: () => void }) {
  const [section, setSection] = useState<Section>("Documents");
  const [chat, setChat] = useState<Conversation | null>(null);
  const [recent, setRecent] = useState<ChatSummary[]>([]);
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [chatList, setChatList] = useState<ListState>("loading");
  const [documentList, setDocumentList] = useState<ListState>("loading");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [disclosed, setDisclosed] = useState(false);
  const [citation, setCitation] = useState<Citation | null>(null);
  const [managedDocument, setManagedDocument] = useState<DocumentSummary | null>(null);
  const managerOrigin = useRef<HTMLButtonElement | null>(null);
  const sourceOrigin = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const scope = useRef<HTMLDialogElement>(null);
  const selected = useRef<Set<string>>(new Set());
  const [custom, setCustom] = useState(false);
  const [selectionSize, setSelectionSize] = useState(0);

  function report(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 401) onSignOut();
    else setError(errorMessage(cause));
  }
  useEffect(() => {
    const controller = new AbortController();
    void api<ChatSummary[]>("/conversations", { signal: controller.signal }).then((items) => {
      if (controller.signal.aborted) return;
      setRecent(items);
      setChatList("loaded");
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      setChatList("unavailable");
      if (cause instanceof ApiError && cause.status !== 401) setError(errorMessage(cause));
    });
    return () => controller.abort();
  }, [version, chat?.id]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = Date.now();
    async function load() {
      try {
        const items = await api<DocumentSummary[]>("/documents", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setDocs(items);
        setDocumentList("loaded");
        if (items.some((item) => item.state === "pending")) {
          timer = setTimeout(load, Date.now() - start > 60_000 ? 5000 : 2000);
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setDocumentList("unavailable");
          setError(errorMessage(cause));
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [version]);

  function navigate(next: Section) {
    drawer.current?.close();
    setChat(null);
    setCitation(null);
    setError("");
    setSection(next);
    requestAnimationFrame(() => heading.current?.focus());
  }
  async function open(id: string) {
    setBusy(true);
    setError("");
    try {
      const detail = await api<Conversation>("/conversations/" + id);
      drawer.current?.close();
      setChat(detail);
      setSection("Chats");
      setCitation(null);
      requestAnimationFrame(() => heading.current?.focus());
    } catch (cause) { report(cause); }
    finally { setBusy(false); }
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { id } = await post<{ id: string }>("/conversations", custom ? { documentIds: [...selected.current] } : {});
      scope.current?.close();
      setDisclosed(true);
      await open(id);
    } catch (cause) { report(cause); }
    finally { setBusy(false); }
  }

  const ready = docs.filter((doc) => doc.state === "ready");
  const shown = docs.filter((doc) => doc.title.toLowerCase().includes(query.trim().toLowerCase()));
  function chooseScope(documentId?: string) {
    setCustom(Boolean(documentId));
    selected.current = new Set(documentId ? [documentId] : ready.map((doc) => doc.id));
    setSelectionSize(selected.current.size);
    setError("");
    scope.current?.showModal();
  }
  function inspect(event: MouseEvent<HTMLButtonElement>, item: Citation) {
    sourceOrigin.current = event.currentTarget;
    setCitation(item);
  }
  function closeSource() {
    setCitation(null);
    requestAnimationFrame(() => sourceOrigin.current?.focus({ preventScroll: true }));
  }
  const sourcePurged = useCallback(() => {
    setCitation(null);
    setChat(null);
    setError(errorMessage("CITATION_NOT_FOUND"));
    setVersion((value) => value + 1);
    requestAnimationFrame(() => heading.current?.focus());
  }, []);
  const chatId = chat?.id;
  const refreshChat = useCallback(async (signal?: AbortSignal) => {
    if (!chatId) return;
    try {
      const detail = await api<Conversation>("/conversations/" + chatId, { signal });
      if (signal?.aborted) return;
      setChat((current) => current?.id === chatId && current.turns.length <= detail.turns.length ? detail : current);
      setCitation((current) => current ? detail.turns.flatMap((turn) => turn.citations).find((item) => item.id === current.id) ?? null : null);
    } catch (cause) {
      if (!signal?.aborted && cause instanceof ApiError && cause.status === 404) {
        setChat((current) => current?.id === chatId ? null : current);
        setCitation(null);
        setError(errorMessage(cause));
        setVersion((value) => value + 1);
      }
    }
  }, [chatId]);
  useEffect(() => {
    if (!chatId) return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void refreshChat(controller.signal); };
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", refresh); };
  }, [chatId, refreshChat]);
  function finishManaging(deleted: boolean) {
    setManagedDocument(null);
    if (deleted) {
      setVersion((value) => value + 1);
      requestAnimationFrame(() => heading.current?.focus());
    } else requestAnimationFrame(() => managerOrigin.current?.focus());
  }

  const nav = (labels: boolean) => sections.map(({ name, icon: Icon }) =>
    <button key={name} className="nav-button" aria-current={section === name ? "page" : undefined}
      title={name} aria-label={name} onClick={() => navigate(name)}><Icon size={18} /><span className={labels ? "" : "nav-label"}>{name}</span></button>);
  const newChat = <button className="primary" disabled={!ready.length || busy} onClick={() => chooseScope()}><Plus size={17} /> New chat</button>;
  return <div className={`shell ${citation ? "source-open" : ""}`}>
    <aside className="rail"><Brand /><nav aria-label="Workspace">{nav(false)}</nav>
      <button className="nav-button history-toggle" aria-label="Open recent chats" onClick={() => drawer.current?.showModal()}><Menu size={18} /></button>
      {recent.length > 0 && <div className="rail-recent"><h2>Recent chats</h2>
        {recent.slice(0, 6).map((item) => <button key={item.id} className="recent" onClick={() => void open(item.id)}>{item.title}</button>)}</div>}
    </aside>
    <header className="compact-head"><button className="icon-button" aria-label="Open navigation" onClick={() => drawer.current?.showModal()}><Menu size={20} /></button><Brand /></header>
    <dialog ref={drawer} className="drawer" aria-label="Workspace navigation">
      <div className="row between"><Brand /><button className="secondary" onClick={() => drawer.current?.close()}>Close</button></div>
      <nav aria-label="Workspace menu">{nav(true)}</nav>
      {recent.length > 0 && <h2>Recent chats</h2>}
      {recent.slice(0, 8).map((item) => <button key={item.id} className="recent" onClick={() => void open(item.id)}>{item.title}</button>)}
    </dialog>
    <main id="main" className={chat ? "chat-main" : "workspace-main"}>
      {error && <p role="alert" className="error workspace-error">{error}</p>}
      {chat ? <Chat key={chat.id} chat={chat} mode={user.provider} heading={heading} onBack={() => navigate("Chats")}
        onTurn={(turn) => {
          setChat((current) => current?.id === chat.id && !current.turns.some((item) => item.id === turn.id)
            ? { ...current, turns: [...current.turns, turn] } : current);
          setVersion((value) => value + 1);
        }}
        onReadOnly={() => {
          setChat((current) => current?.id === chat.id ? { ...current, readOnly: true } : current);
          void refreshChat();
        }} onPurged={sourcePurged}
        onSessionEnd={onSignOut} newChat={newChat} onSource={inspect} /> :
        <div className="library">
          <header className="page-title row between"><div><h1 ref={heading} tabIndex={-1}>{section}</h1>
            <p className="muted">{sectionDescription[section]}</p></div>
            {section !== "Settings" && newChat}</header>
          {section === "Documents" && <>
            <UploadForm onUpload={() => setVersion((value) => value + 1)} />
            <div className="row between library-actions"><h2>Document library</h2><label className="search"><Search size={17} /><span className="sr-only">Search titles</span>
              <input type="search" placeholder="Search titles" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            </div>
            <div className="document-list" aria-label="Documents">
              {shown.map((doc) => <div className="document-row" key={doc.id}>
                <span className="doc-icon"><FileText size={18} aria-hidden="true" /></span>
                <div className="doc-name"><strong>{doc.title}</strong><span className="metadata">Version {doc.number} · {doc.filename}</span>
                  {doc.errorCode && <span className="error-text">{errorMessage(doc.errorCode)}</span>}
                  {!!doc.textlessCount && <span className="muted">{doc.textlessCount} pages without searchable text</span>}</div>
                <span className={`status ${doc.state}`}>
                  {doc.state === "ready" ? <CheckCircle2 size={15} /> : doc.state === "failed" ? <CircleAlert size={15} /> : <LoaderCircle size={15} />}
                  {doc.status}</span>
                <time dateTime={doc.updatedAt} className="metadata">{formatDate(doc.updatedAt)}</time>
                <div className="doc-action row">
                  {doc.state === "ready" && <button className="text-button" aria-label={`Chat with ${doc.title}`}
                    disabled={busy} onClick={() => chooseScope(doc.id)}>Chat</button>}
                  <button className="text-button" aria-label={`Manage ${doc.title}`} onClick={(event) => {
                    managerOrigin.current = event.currentTarget;
                    setManagedDocument(doc);
                  }}>Manage</button>
                </div>
              </div>)}
              {documentList === "loading" && <p className="empty list-status" role="status">Loading documents…</p>}
              {documentList === "unavailable" && !shown.length && <p className="empty list-status">Documents are unavailable.</p>}
              {documentList === "loaded" && !shown.length && <div className="empty list-empty"><span className="state-icon">{docs.length ? <Search size={20} /> : <FileText size={20} />}</span>
                <h3>{docs.length ? "No matching documents" : "No documents yet"}</h3>
                <p>{docs.length ? "Try a different title." : "Upload a PDF to start your library."}</p></div>}
            </div>
          </>}
          {section === "Chats" && <div className="document-list">
            {recent.map((item) => <button className="chat-row" key={item.id} disabled={busy} onClick={() => void open(item.id)}>
              <span className="state-icon"><MessageSquare size={18} /></span><span>{item.title}</span>{item.readOnly && <span className="metadata">Read-only</span>}</button>)}
            {chatList === "loading" && <p className="empty list-status" role="status">Loading chats…</p>}
            {chatList === "unavailable" && !recent.length && <p className="empty list-status">Chats are unavailable.</p>}
            {chatList === "loaded" && !recent.length && <div className="empty list-empty"><span className="state-icon"><MessageSquare size={20} /></span>
                <h3>No conversations yet</h3><p>Start a chat when a document is ready.</p></div>}
          </div>}
          {section === "Settings" && <div className="settings stack">
            <h2>Account</h2><p>{user.email}</p>
            <button className="secondary" disabled={busy} onClick={() => {
              setBusy(true);
              void post("/auth/logout").then(onSignOut).catch(report).finally(() => setBusy(false));
            }}>Sign out</button>
            <h2>External AI</h2><p>{disclosure}</p>
            {user.provider === "mock" && <p className="mode">Offline mock mode</p>}
            {user.provider === "disabled" && <p className="mode">Live answers are unavailable.</p>}
            <h2>Data retention</h2><p>Application deletion removes live records. Provider copies, database logs and backups follow their own retention policies.</p>
          </div>}
        </div>}
    </main>
    {citation && chat && <SourceViewer chat={chat.id} citation={citation} onClose={closeSource} onUnavailable={sourcePurged} />}
    {managedDocument && <DocumentManager key={managedDocument.id} document={managedDocument}
      onClose={() => finishManaging(false)} onDeleted={() => finishManaging(true)} onChange={() => setVersion((value) => value + 1)} />}
    <dialog ref={scope} className="scope-dialog" aria-labelledby="scope-title">
      <form onSubmit={create} className="stack">
        <h2 id="scope-title">Choose chat documents</h2>
        {(!disclosed || user.provider === "mock") && <p className="muted">{user.provider === "mock" ? "Offline mock mode. Prompts and excerpts stay local in this session." : disclosure}</p>}
        <label className="check"><input type="checkbox" checked={custom} onChange={(event) => setCustom(event.target.checked)} /> Select specific documents</label>
        {custom ? <fieldset><legend>Ready documents</legend>{ready.map((doc) => <label className="check" key={doc.id}>
          <input type="checkbox" checked={selected.current.has(doc.id)} onChange={(event) => {
            if (event.target.checked) selected.current.add(doc.id); else selected.current.delete(doc.id);
            setSelectionSize(selected.current.size);
          }} />{doc.title} <span className="metadata">v{doc.number}</span></label>)}</fieldset>
          : <p className="muted">All {ready.length} ready documents</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row justify-end"><button className="secondary" type="button" disabled={busy} onClick={() => scope.current?.close()}>Cancel</button>
          <button className="primary" disabled={busy || (custom ? !selectionSize : !ready.length)}>{busy ? "Starting…" : "Start chat"}</button></div>
      </form>
    </dialog>
  </div>;
}

function UploadForm({ onUpload }: { onUpload: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    if (file.size > MAX_PDF_BYTES) { setError(errorMessage("PDF_TOO_LARGE")); return; }
    setBusy(true);
    setAccepted(false);
    setError("");
    setProgress(null);
    const controller = new AbortController();
    active.current = controller;
    try {
      await upload(file, setProgress, controller.signal);
      setFile(null);
      if (input.current) input.current.value = "";
      setAccepted(true);
      onUpload();
    } catch (cause) { if (!controller.signal.aborted) setError(errorMessage(cause)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <form className="upload-form" onSubmit={submit}>
    <div className="upload-title"><span className="state-icon"><Upload size={19} aria-hidden="true" /></span>
      <div><label htmlFor="pdf-upload">Upload PDF</label><p className="muted" id="upload-size">Up to 10 MiB · 200 pages</p></div></div>
    <input ref={input} id="pdf-upload" type="file" accept="application/pdf,.pdf" disabled={busy} aria-describedby="upload-size"
      onChange={(event) => { setFile(event.target.files?.[0] ?? null); setAccepted(false); setError(""); }} />
    <button className="primary" disabled={!file || busy}>{busy ? "Uploading…" : "Upload"}</button>
    {file && <p className="metadata full">{file.name} · {new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(file.size / 1024)} KiB</p>}
    {busy && <div className="full"><progress aria-label="PDF transfer" value={progress ?? undefined} max={100} />
      {progress === 100 && <p role="status">Waiting for upload acceptance…</p>}</div>}
    {error && <p className="error full" role="alert">{error}</p>}
    {accepted && <p role="status" className="full muted">Upload accepted. Track indexing in the document library.</p>}
  </form>;
}

function Chat({ chat, mode, heading, onBack, onTurn, onSource, onReadOnly, onPurged, onSessionEnd, newChat }: {
  chat: Conversation; mode: Identity["provider"]; heading: React.RefObject<HTMLHeadingElement | null>; onBack: () => void;
  onTurn: (turn: Turn) => void; onSource: (event: MouseEvent<HTMLButtonElement>, source: Citation) => void;
  onReadOnly: () => void; onPurged: () => void; onSessionEnd: () => void; newChat: React.ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<{ id: string; question: string } | null>(null);
  const [failed, setFailed] = useState<typeof pending>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const controller = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (pending || announcement) bottom.current?.scrollIntoView({ block: "end" }); }, [pending, announcement]);
  async function send(turn: NonNullable<typeof pending>) {
    if (!turn.question.trim() || controller.current || chat.readOnly) return;
    const request = new AbortController();
    controller.current = request;
    setPending(turn);
    setError("");
    setFailed(null);
    setAnnouncement("");
    try {
      const answer = await api<Turn>(`/conversations/${chat.id}/messages`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: request.signal,
        body: JSON.stringify({ turnId: turn.id, question: turn.question }),
      });
      if (request.signal.aborted) return;
      onTurn(answer);
      setDraft("");
      setAnnouncement("Answer ready.");
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) { onSessionEnd(); return; }
      if (cause instanceof ApiError && cause.code === "CONVERSATION_NOT_FOUND") { onPurged(); return; }
      setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.code === "CONVERSATION_READ_ONLY") onReadOnly();
      else setFailed(turn);
    } finally {
      if (controller.current === request) controller.current = null;
      if (!request.signal.aborted) setPending(null);
    }
  }
  return <>
    <header className="chat-header"><div className="reading-width">
      <button className="text-button" onClick={onBack}><ArrowLeft size={16} /> Chats</button>
      <h1 ref={heading} tabIndex={-1}>{chat.title}</h1>
      {mode === "mock" && <p className="metadata">Offline mock mode</p>}
      {mode === "disabled" && <p className="muted">Live answers are unavailable.</p>}
      <details className="bindings"><summary>{chat.scope.length} {chat.scope.length === 1 ? "document" : "documents"} in this chat</summary>
        <ul>{chat.scope.map((item) => <li key={item.id}>{item.title} <span className="metadata">v{item.version}</span></li>)}</ul></details>
    </div></header>
    <div className="transcript"><div className="reading-width">
      {!chat.turns.length && !pending && !failed && !chat.readOnly && <div className="empty chat-empty">
        <span className="state-icon"><MessageSquare size={22} aria-hidden="true" /></span>
        <h2>Ask a question about your documents</h2>
        <button className="secondary" onClick={() => { setDraft("What are the main findings?"); composer.current?.focus(); }}>What are the main findings?</button>
      </div>}
      {chat.turns.map((turn) => <article key={turn.id} className="exchange">
        <p className="message-label">You</p><p className="question">{turn.question}</p>
        <p className="message-label">ViralLens</p>
        {turn.answer.claims.map((claim, index) => <div className="claim" key={index}><p>{claim}</p>
          <div className="citations">{turn.citations.filter((item) => item.claim === index).map((item) =>
            <button key={item.id} className="citation" onClick={(event) => onSource(event, item)}
              aria-label={`Open ${item.filename}, version ${item.version}, page ${item.page}`}><FileText size={15} /> Page {item.page}</button>)}</div>
        </div>)}
      </article>)}
      {(pending || failed) && !chat.readOnly && <article className="exchange"><p className="message-label">You</p><p className="question">{(pending ?? failed)?.question}</p>
        {pending && <p className="muted" role="status"><LoaderCircle className="inline" size={16} /> Finding sources and preparing an answer</p>}
      </article>}
      <div ref={bottom} />
    </div></div>
    <div className="composer-wrap"><div className="reading-width">
      <span className="sr-only" role="status">{announcement}</span>
      {error && <p className="error" role="alert">{error}</p>}
      {chat.readOnly ? <div className="row between"><p>This chat is read-only. Its original citations remain available.</p>{newChat}</div> :
        <form className="composer" onSubmit={(event) => {
          event.preventDefault();
          void send(failed?.question === draft ? failed : { id: crypto.randomUUID(), question: draft });
        }}>
          <label className="sr-only" htmlFor="question">Question</label>
          <textarea ref={composer} id="question" rows={2} maxLength={1000} placeholder="Ask a question…"
            disabled={Boolean(pending)} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <button aria-label={failed?.question === draft ? "Retry question" : "Send question"} className="primary"
            disabled={Boolean(pending) || !draft.trim()}>{failed?.question === draft ? "Retry" : <ArrowUp size={20} />}</button>
        </form>}
    </div></div>
  </>;
}
