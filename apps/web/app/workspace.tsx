"use client";

import dynamic from "next/dynamic";
import {
  useCallback, useEffect, useRef, useState,
  type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent,
} from "react";
import {
  ArrowLeft, ArrowRight, ArrowUp, CheckCircle2, ChevronRight, CircleAlert, Database,
  Eye, EyeOff, FileSearch, FileText, History, LoaderCircle, LockKeyhole, LogOut, Mail,
  Menu, MessageSquare, MoreHorizontal, Plus, Search, Settings, ShieldCheck, Sparkles,
  UploadCloud, X,
} from "lucide-react";
import type { Citation, Conversation, DocumentSummary, Identity, Turn } from "../../../packages/shared/src/g1";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits";
import { api, ApiError, errorMessage, post, upload } from "./client";
import DocumentManager from "./document-manager";

const SourceViewer = dynamic(() => import("./source-viewer"), {
  ssr: false,
  loading: () => <div className="source-loading" role="status"><LoaderCircle className="spin" size={18} /> Opening source…</div>,
});

const sections = [
  { name: "Documents", icon: FileText },
  { name: "Chats", icon: MessageSquare },
  { name: "Settings", icon: Settings },
] as const;
type Section = typeof sections[number]["name"];
type ListState = "loading" | "loaded" | "unavailable";
type ChatSummary = Pick<Conversation, "id" | "title" | "readOnly">;

const sectionDescription: Record<Section, string> = {
  Documents: "A private library for the documents you think with.",
  Chats: "Conversations, cited answers, and the sources behind them.",
  Settings: "Your account, privacy, and workspace details.",
};
const disclosure = "Your question, shortened recent exchanges and selected excerpts may be sent to Groq. Original PDFs and embeddings stay local. Groq may retain data for reliability and abuse monitoring for up to 30 days, subject to legal exceptions.";

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
const formatSize = (bytes: number) => bytes >= 1_048_576
  ? `${(bytes / 1_048_576).toFixed(1)} MiB`
  : `${Math.max(1, Math.ceil(bytes / 1024))} KiB`;
const initials = (email: string) => email.slice(0, 2).toUpperCase();
const providerLabel = (provider: Identity["provider"]) => provider === "groq" ? "Groq connected" : provider === "mock" ? "Mock preview" : "AI disabled";

function Brand({ light = false, tagline = false }: { light?: boolean; tagline?: boolean }) {
  return <span className={"brand" + (light ? " brand-light" : "")}>
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="brand-glyph">
        <circle cx="12" cy="12" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M12 5.6v2.1M12 16.3v2.1M5.6 12h2.1M16.3 12h2.1" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.1" opacity=".62" />
        <circle cx="12" cy="12" r="1.35" fill="#34D399" />
      </svg>
    </span>
    <span className="brand-copy">
      <span className="brand-name">ViralLens<span className="brand-period">.</span></span>
      {tagline && <span className="brand-tagline">Document intelligence</span>}
    </span>
  </span>;
}

function Auth({ onSignIn }: { onSignIn: (user: Identity) => void }) {
  const [register, setRegister] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const alert = useRef<HTMLParagraphElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => { if (serverError) alert.current?.focus(); }, [serverError]);

  function switchMode() {
    setRegister(!register);
    setServerError("");
    setFieldErrors({});
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const emailValue = String(fields.get("email") ?? "").trim();
    const passwordValue = String(fields.get("password") ?? "");
    const next: typeof fieldErrors = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) next.email = "Enter a valid email address.";
    if (passwordValue.length < 8) next.password = "Use at least 8 characters.";
    setFieldErrors(next);
    if (Object.keys(next).length) {
      requestAnimationFrame(() => (next.email ? email : password).current?.focus());
      return;
    }
    setBusy(true);
    setServerError("");
    try {
      onSignIn(await post<Identity>(register ? "/auth/register" : "/auth/login", {
        email: emailValue, password: passwordValue,
      }));
    } catch (cause) { setServerError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <main id="main" className="auth-shell">
    <section className="auth-story" aria-label="About ViralLens">
      <Brand light tagline />
      <div className="auth-story-copy">
        <p className="eyebrow eyebrow-light"><span className="eyebrow-dot" /> Private document intelligence</p>
        <p className="auth-headline">Every answer,<br /><span>traced to the source.</span></p>
        <p className="auth-lead">Ask your PDFs directly. ViralLens finds the evidence, cites the exact page, and keeps the original close at hand.</p>
      </div>
      <div className="auth-proof" aria-hidden="true">
        <div className="auth-proof-head">
          <span className="auth-proof-file"><FileText size={14} /> orchid-survey.pdf</span>
          <span className="auth-proof-verified"><CheckCircle2 size={13} /> Verified</span>
        </div>
        <blockquote>“Orchid survey counted exactly 31 specimens.”</blockquote>
        <div className="auth-proof-foot"><span>Version 1</span><span>Cited page 2</span><span className="auth-proof-line" /></div>
      </div>
      <ul className="auth-points">
        <li><FileSearch size={17} aria-hidden="true" /><div><strong>Source-grounded answers</strong><span>Every claim links to the page it came from.</span></div></li>
        <li><ShieldCheck size={17} aria-hidden="true" /><div><strong>Private by design</strong><span>Your PDFs and embeddings stay local.</span></div></li>
        <li><Sparkles size={17} aria-hidden="true" /><div><strong>Ready in moments</strong><span>Upload, index, and ask without the setup.</span></div></li>
      </ul>
      <p className="auth-foot">A quieter way to read, research, and verify.</p>
    </section>
    <section className="auth-panel" aria-labelledby="auth-title">
      <div className="auth-mobile-brand"><Brand /></div>
      <div className="auth-form-wrap">
        <header className="auth-heading">
          <p className="eyebrow">{register ? "Start your workspace" : "Welcome back"}</p>
          <h1 id="auth-title">{register ? "Create your account" : "Sign in to ViralLens"}</h1>
          <p>{register ? "A private space for questions you can verify." : "Continue to your document workspace."}</p>
        </header>
        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <div className={"input-shell" + (fieldErrors.email ? " invalid" : "")}>
              <Mail size={16} aria-hidden="true" />
              <input ref={email} id="auth-email" name="email" type="email" autoComplete="email" required maxLength={254}
                aria-invalid={fieldErrors.email ? true : undefined}
                aria-describedby={fieldErrors.email ? "auth-email-error" : undefined}
                onChange={() => setFieldErrors((current) => ({ ...current, email: undefined }))} />
            </div>
            {fieldErrors.email && <p className="field-error" id="auth-email-error">{fieldErrors.email}</p>}
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <div className={"input-shell" + (fieldErrors.password ? " invalid" : "")}>
              <LockKeyhole size={16} aria-hidden="true" />
              <input ref={password} id="auth-password" name="password" type={show ? "text" : "password"} required minLength={8}
                autoComplete={register ? "new-password" : "current-password"}
                aria-invalid={fieldErrors.password ? true : undefined}
                aria-describedby={[register ? "auth-password-help" : "", fieldErrors.password ? "auth-password-error" : ""].filter(Boolean).join(" ") || undefined}
                onChange={() => setFieldErrors((current) => ({ ...current, password: undefined }))} />
              <button className="password-toggle" type="button" aria-label={show ? "Hide password" : "Show password"}
                onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            </div>
            {register && <p className="field-hint" id="auth-password-help">Use at least 8 characters.</p>}
            {fieldErrors.password && <p className="field-error" id="auth-password-error">{fieldErrors.password}</p>}
          </div>
          {serverError && <p ref={alert} tabIndex={-1} className="form-alert" role="alert"><CircleAlert size={16} aria-hidden="true" />{serverError}</p>}
          <button className="primary auth-submit" disabled={busy}>
            {busy ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <ArrowRight size={17} aria-hidden="true" />}
            {busy ? (register ? "Creating account…" : "Signing in…") : register ? "Create account" : "Sign in"}
          </button>
        </form>
        <button className="auth-switch-button" onClick={switchMode}>
          {register ? "Already have an account? Sign in" : "New to ViralLens? Create an account"}
        </button>
        <div className="auth-trust">
          <span><ShieldCheck size={14} aria-hidden="true" /> Private workspace</span>
          <span><FileSearch size={14} aria-hidden="true" /> Source-level citations</span>
        </div>
      </div>
      <p className="auth-legal">Your documents stay private. Access is limited to your signed-in account.</p>
    </section>
  </main>;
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
  if (startupError) return <main id="main" className="auth-boot">
    <div className="boot-card" role="alert"><span className="boot-icon"><CircleAlert size={18} /></span>
      <h1>Workspace unavailable</h1><p>{startupError}</p>
      <button className="primary" onClick={() => { setStartupError(""); setStartupRetry(startupRetry + 1); }}>Retry</button>
    </div>
  </main>;
  if (user === undefined) return <main id="main" className="auth-boot">
    <div className="startup" role="status"><Brand /><p><LoaderCircle className="spin" size={15} aria-hidden="true" /> Loading workspace…</p></div>
  </main>;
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
  function signOut() {
    setBusy(true);
    void post("/auth/logout").then(onSignOut).catch(report).finally(() => setBusy(false));
  }

  const ready = docs.filter((doc) => doc.state === "ready");
  const shown = docs.filter((doc) => doc.title.toLowerCase().includes(query.trim().toLowerCase()));
  const storage = docs.reduce((total, doc) => total + doc.byteCount, 0);
  const canChat = ready.length > 0 && !busy;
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

  const nav = (labels: boolean) => <nav className="primary-nav" aria-label="Workspace">
    <p className="nav-heading">Workspace</p>
    {sections.map(({ name, icon: Icon }) => <button key={name} className="nav-button" aria-current={section === name ? "page" : undefined}
      title={name} aria-label={name} onClick={() => navigate(name)}>
      <Icon size={17} aria-hidden="true" /><span className={labels ? "nav-text" : "nav-text nav-visually-hidden"}>{name}</span>
      {name === "Documents" && docs.length > 0 && <span className="nav-count" aria-hidden="true">{docs.length}</span>}
    </button>)}
  </nav>;
  const newChatButton = (variant = "") => <button className={"primary new-chat " + variant} aria-label="New chat" title="New chat" disabled={!canChat} onClick={() => chooseScope()}>
    <Plus size={16} aria-hidden="true" /><span>New chat</span>
  </button>;
  const accountStatus = <span className={"provider-status " + user.provider}><span className="provider-dot" aria-hidden="true" />{providerLabel(user.provider)}</span>;
  const recentList = (limit: number) => recent.length
    ? recent.slice(0, limit).map((item) => <button key={item.id} className="recent-item" aria-current={chat?.id === item.id ? "true" : undefined}
      onClick={() => void open(item.id)} title={item.title}>
      <MessageSquare size={14} aria-hidden="true" /><span>{item.title}</span>{item.readOnly && <span className="recent-readonly" title="Read-only">Locked</span>}
    </button>)
    : <p className="rail-empty">No conversations yet</p>;

  return <div className={"app-shell" + (citation ? " with-source" : "")}>
    <aside className="sidebar">
      <div className="sidebar-brand"><Brand tagline /></div>
      {newChatButton("sidebar-new-chat")}
      {nav(true)}
      <div className="rail-recent">
        <div className="rail-section-head"><span>Recent</span><History size={13} aria-hidden="true" /></div>
        {chatList === "loading" ? <div className="rail-skeletons" aria-hidden="true"><span /><span /><span /></div> : recentList(5)}
      </div>
      <div className="rail-spacer" />
      <button className="nav-button rail-history" aria-label="Recent conversations" title="Recent conversations" onClick={() => drawer.current?.showModal()}>
        <History size={17} aria-hidden="true" /><span className="nav-text nav-visually-hidden">Recent conversations</span>
      </button>
      <div className="rail-account">
        <button className="rail-account-main" aria-label="Account and workspace" onClick={() => drawer.current?.showModal()}>
          <span className="avatar" aria-hidden="true">{initials(user.email)}</span>
          <span className="account-copy"><strong>Personal workspace</strong>{accountStatus}</span>
        </button>
        <button className="icon-button rail-signout" aria-label="Sign out" title="Sign out" disabled={busy} onClick={signOut}>
          <LogOut size={16} aria-hidden="true" />
        </button>
      </div>
    </aside>
    <header className="compact-head">
      <button className="icon-button" aria-label="Open navigation" onClick={() => drawer.current?.showModal()}><Menu size={19} /></button>
      <Brand />
      <span className="compact-spacer" aria-hidden="true" />
    </header>
    <dialog ref={drawer} className="drawer" aria-label="Workspace navigation">
      <div className="drawer-head"><Brand /><button className="icon-button" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X size={18} /></button></div>
      {newChatButton("drawer-new-chat")}
      {nav(true)}
      <div className="drawer-recent">
        <div className="rail-section-head"><span>Recent conversations</span><History size={13} aria-hidden="true" /></div>
        {recentList(8)}
      </div>
      <div className="rail-spacer" />
      <div className="drawer-account">
        <div className="rail-account"><span className="avatar" aria-hidden="true">{initials(user.email)}</span>
          <span className="account-copy"><strong>Personal workspace</strong><span className="account-email">{user.email}</span>{accountStatus}</span></div>
        <button className="secondary drawer-signout" disabled={busy} onClick={signOut}><LogOut size={16} aria-hidden="true" /> Sign out</button>
      </div>
    </dialog>
    <main id="main" className={chat ? "chat-main" : "workspace-main"}>
      {error && <div className="app-alert" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{error}</span>
        <button className="icon-button alert-dismiss" aria-label="Dismiss error" onClick={() => setError("")}><X size={15} /></button></div>}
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
        onSessionEnd={onSignOut} newChat={<button className="secondary new-chat" aria-label="New chat" title="New chat" disabled={!canChat} onClick={() => chooseScope()}>
          <Plus size={16} aria-hidden="true" /><span>New chat</span></button>} onSource={inspect} /> :
        <div className="page">
          <header className="page-head">
            <div><p className="eyebrow">Workspace</p><h1 ref={heading} tabIndex={-1}>{section}</h1>
              <p className="page-lede">{sectionDescription[section]}</p></div>
            {section !== "Settings" && <div className="page-actions">{newChatButton()}</div>}
          </header>
          {section === "Documents" && <>
            <section className="stat-grid" aria-label="Workspace summary">
              <article className="stat-card"><span className="stat-icon"><FileText size={17} aria-hidden="true" /></span>
                <div><span className="stat-label">Documents</span><strong>{docs.length}</strong></div></article>
              <article className="stat-card"><span className="stat-icon ready"><CheckCircle2 size={17} aria-hidden="true" /></span>
                <div><span className="stat-label">Ready to chat</span><strong>{ready.length}</strong></div></article>
              <article className="stat-card"><span className="stat-icon neutral"><Database size={17} aria-hidden="true" /></span>
                <div><span className="stat-label">Library storage</span><strong>{formatSize(storage)}</strong><span className="stat-detail">of 100 MiB</span></div></article>
            </section>
            <UploadForm onUpload={() => setVersion((value) => value + 1)} />
            <section className="panel library-panel" aria-labelledby="library-title">
              <header className="panel-head">
                <div><h2 id="library-title">Document library</h2><p className="panel-sub">{docs.length} {docs.length === 1 ? "document" : "documents"} · {ready.length} ready</p></div>
                <label className="search-field"><Search size={15} aria-hidden="true" /><span className="sr-only">Search titles</span>
                  <input type="search" placeholder="Search documents" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
              </header>
              <div className="list-columns" aria-hidden="true"><span>Document</span><span>Status</span><span>Updated</span><span className="list-column-actions">Actions</span></div>
              <div className="document-list" aria-label="Documents" aria-busy={documentList === "loading"}>
                {shown.map((doc) => <article className="document-row" key={doc.id}>
                  <span className="doc-icon"><FileText size={18} aria-hidden="true" /></span>
                  <div className="doc-name">
                    <strong>{doc.title}</strong>
                    <span className="doc-meta">PDF · v{doc.number} · {formatSize(doc.byteCount)}</span>
                    {doc.errorCode && <span className="error-text">{errorMessage(doc.errorCode)}</span>}
                    {!!doc.textlessCount && <span className="doc-note">{doc.textlessCount} {doc.textlessCount === 1 ? "page" : "pages"} without searchable text</span>}
                  </div>
                  <span className={"status " + doc.state}>
                    {doc.state === "ready" ? <CheckCircle2 size={14} aria-hidden="true" /> : doc.state === "failed" ? <CircleAlert size={14} aria-hidden="true" /> : doc.state === "pending" ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <History size={14} aria-hidden="true" />}
                    {doc.status}
                  </span>
                  <time dateTime={doc.updatedAt} className="doc-date">{formatDate(doc.updatedAt)}</time>
                  <div className="doc-actions">
                    {doc.state === "ready" && <button className="doc-chat-button" aria-label={`Chat with ${doc.title}`} disabled={busy} onClick={() => chooseScope(doc.id)}>
                      <MessageSquare size={14} aria-hidden="true" /><span>Chat</span></button>}
                    <button className="doc-manage-button" aria-label={`Manage ${doc.title}`} title={`Manage ${doc.title}`} onClick={(event) => {
                      managerOrigin.current = event.currentTarget;
                      setManagedDocument(doc);
                    }}><MoreHorizontal size={17} aria-hidden="true" /><span>Manage</span></button>
                  </div>
                </article>)}
                {documentList === "loading" && <div className="skeleton-list" role="status"><span className="sr-only">Loading documents…</span>
                  {[0, 1, 2].map((row) => <div className="skeleton-row" key={row} aria-hidden="true"><span className="skeleton-box" /><span className="skeleton-line wide" /><span className="skeleton-line" /></div>)}</div>}
                {documentList === "unavailable" && !shown.length && <div className="empty-state">
                  <span className="empty-icon"><CircleAlert size={20} aria-hidden="true" /></span><h3>Library unavailable</h3><p>Refresh the page to try loading your documents again.</p></div>}
                {documentList === "loaded" && !shown.length && <div className="empty-state">
                  <span className="empty-icon">{docs.length ? <Search size={20} aria-hidden="true" /> : <UploadCloud size={20} aria-hidden="true" />}</span>
                  <h3>{docs.length ? "No matching documents" : "Your library is empty"}</h3>
                  <p>{docs.length ? "Try a different title or clear the search." : "Drop in a PDF to begin asking questions with sources."}</p>
                  {!docs.length && <button className="secondary empty-action" onClick={() => (globalThis.document.getElementById("pdf-upload") as HTMLInputElement | null)?.click()}>
                    <Plus size={15} aria-hidden="true" /> Add your first PDF</button>}
                </div>}
              </div>
            </section>
          </>}
          {section === "Chats" && <section className="panel chat-panel" aria-labelledby="chats-title">
            <header className="panel-head"><div><h2 id="chats-title">Conversations</h2><p className="panel-sub">Every answer keeps its original evidence.</p></div></header>
            <div className="chat-list" aria-busy={chatList === "loading"}>
              {recent.map((item) => <button className="chat-row" key={item.id} disabled={busy} onClick={() => void open(item.id)}>
                <span className="chat-row-icon"><MessageSquare size={17} aria-hidden="true" /></span>
                <span className="chat-row-copy"><strong>{item.title}</strong><span>{item.readOnly ? "Read-only conversation" : "Document conversation"}</span></span>
                {item.readOnly && <span className="readonly-badge"><LockKeyhole size={12} aria-hidden="true" /> Read-only</span>}
                <ChevronRight className="chat-row-chevron" size={16} aria-hidden="true" />
              </button>)}
              {chatList === "loading" && <div className="skeleton-list" role="status"><span className="sr-only">Loading chats…</span>
                {[0, 1, 2].map((row) => <div className="skeleton-row" key={row} aria-hidden="true"><span className="skeleton-box" /><span className="skeleton-line wide" /></div>)}</div>}
              {chatList === "unavailable" && !recent.length && <div className="empty-state">
                <span className="empty-icon"><CircleAlert size={20} aria-hidden="true" /></span><h3>Conversations unavailable</h3><p>Refresh the page to try again.</p></div>}
              {chatList === "loaded" && !recent.length && <div className="empty-state">
                <span className="empty-icon"><MessageSquare size={20} aria-hidden="true" /></span><h3>No conversations yet</h3>
                <p>Start a chat when a document is ready. Every answer will keep its sources.</p></div>}
            </div>
          </section>}
          {section === "Settings" && <div className="settings-grid">
            <section className="settings-card" aria-labelledby="settings-account">
              <header className="settings-card-head"><span className="settings-icon"><ShieldCheck size={17} aria-hidden="true" /></span>
                <div><h2 id="settings-account">Account</h2><p>Your private ViralLens workspace.</p></div></header>
              <div className="account-summary"><span className="avatar large" aria-hidden="true">{initials(user.email)}</span>
                <div><strong>Personal workspace</strong><span>{user.email}</span></div></div>
              <div className="settings-row"><span>Session</span><button className="secondary" disabled={busy} onClick={signOut}><LogOut size={15} aria-hidden="true" /> Sign out</button></div>
            </section>
            <section className="settings-card" aria-labelledby="settings-ai">
              <header className="settings-card-head"><span className="settings-icon"><Sparkles size={17} aria-hidden="true" /></span>
                <div><h2 id="settings-ai">AI provider</h2><p>Configured securely on the server.</p></div></header>
              <div className="provider-card">{accountStatus}
                <p>{user.provider === "mock" ? "Offline mock mode returns extractive answers from your indexed documents. No external AI requests are made." : user.provider === "groq" ? "Answers are generated with Groq under the verified Free plan. Only the prompt and selected evidence are sent." : "Live answers are unavailable until the operator enables a verified provider."}</p></div>
              <p className="settings-note">Provider credentials never reach the browser. User settings cannot change the provider.</p>
            </section>
            <section className="settings-card wide" aria-labelledby="settings-privacy">
              <header className="settings-card-head"><span className="settings-icon"><FileSearch size={17} aria-hidden="true" /></span>
                <div><h2 id="settings-privacy">Privacy and external AI</h2><p>What stays here, and what may leave.</p></div></header>
              <div className="data-flow">
                <div><span className="data-flow-label local"><LockKeyhole size={13} aria-hidden="true" /> Stays local</span>
                  <p>Original PDFs, extracted pages, embeddings, and saved citations remain in your private workspace.</p></div>
                <div><span className="data-flow-label external"><ArrowRight size={13} aria-hidden="true" /> May be sent</span>
                  <p>{disclosure}</p></div>
              </div>
            </section>
            <section className="settings-card wide" aria-labelledby="settings-retention">
              <header className="settings-card-head"><span className="settings-icon"><Database size={17} aria-hidden="true" /></span>
                <div><h2 id="settings-retention">Data retention</h2><p>Deletion and provider copies.</p></div></header>
              <p className="settings-copy">Deleting a document removes its live records, original files, index, and every conversation scoped to it. Provider copies, database logs, and backups follow their own retention policies.</p>
            </section>
          </div>}
        </div>}
    </main>
    {citation && chat && <SourceViewer chat={chat.id} citation={citation} onClose={closeSource} onUnavailable={sourcePurged} />}
    {managedDocument && <DocumentManager key={managedDocument.id} document={managedDocument}
      onClose={() => finishManaging(false)} onDeleted={() => finishManaging(true)} onChange={() => setVersion((value) => value + 1)} />}
    <dialog ref={scope} className="modal scope-dialog" aria-labelledby="scope-title">
      <div className="modal-head">
        <div><p className="eyebrow">New conversation</p><h2 id="scope-title">Choose your sources</h2></div>
        <button className="icon-button" aria-label="Close new chat" onClick={() => scope.current?.close()}><X size={17} /></button>
      </div>
      <form onSubmit={create} className="scope-form">
        <p className="modal-lede">Ask across every ready document, or keep this conversation focused on a selection.</p>
        {(!disclosed || user.provider === "mock") && <p className="modal-note"><ShieldCheck size={14} aria-hidden="true" />
          {user.provider === "mock" ? "Offline mock mode. Prompts and excerpts stay local in this session." : disclosure}</p>}
        <label className="choice-card"><input type="checkbox" checked={custom} onChange={(event) => setCustom(event.target.checked)} />
          <span><strong>Choose specific documents</strong><span>Limit retrieval to the sources you select.</span></span></label>
        {custom ? <fieldset className="scope-list"><legend>Ready documents</legend>{ready.map((doc) => <label className="scope-option" key={doc.id}>
          <input type="checkbox" checked={selected.current.has(doc.id)} onChange={(event) => {
            if (event.target.checked) selected.current.add(doc.id); else selected.current.delete(doc.id);
            setSelectionSize(selected.current.size);
          }} /><FileText size={15} aria-hidden="true" /><span>{doc.title}</span><span className="metadata">v{doc.number}</span></label>)}</fieldset>
          : <div className="scope-all"><span className="scope-all-icon"><FileText size={17} aria-hidden="true" /></span>
            <div><strong>All {ready.length} ready {ready.length === 1 ? "document" : "documents"}</strong><span>New uploads stay outside this conversation once it begins.</span></div></div>}
        {error && <p className="form-alert" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
        <div className="modal-actions"><button className="secondary" type="button" disabled={busy} onClick={() => scope.current?.close()}>Cancel</button>
          <button className="primary" disabled={busy || (custom ? !selectionSize : !ready.length)}>{busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <MessageSquare size={16} aria-hidden="true" />}{busy ? "Starting…" : "Start chat"}</button></div>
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
  const [dragging, setDragging] = useState(false);
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => active.current?.abort(), []);

  function select(next: File | null | undefined) {
    if (!next) return;
    setAccepted(false);
    setError("");
    if (next.size > MAX_PDF_BYTES) { setFile(null); setError(errorMessage("PDF_TOO_LARGE")); return; }
    if (next.type !== "application/pdf" && !next.name.toLowerCase().endsWith(".pdf")) {
      setFile(null); setError("Choose a PDF file to upload."); return;
    }
    setFile(next);
  }
  function browse() { input.current?.click(); }
  function drop(event: DragEvent<HTMLFormElement>) {
    event.preventDefault();
    setDragging(false);
    select(event.dataTransfer.files?.[0]);
  }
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

  return <form className={"upload-card" + (dragging ? " dragging" : "")} onSubmit={submit}
    onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
    onDragOver={(event) => event.preventDefault()}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={drop}>
    <input ref={input} id="pdf-upload" className="sr-only" type="file" accept="application/pdf,.pdf" tabIndex={-1}
      disabled={busy} aria-label="Upload PDF" aria-describedby="upload-size"
      onChange={(event) => select(event.target.files?.[0])} />
    <div className="upload-main">
      <span className="upload-icon" aria-hidden="true"><UploadCloud size={21} /></span>
      <div className="upload-copy">
        <h2>Upload a PDF</h2>
        <p id="upload-size">Drag and drop a document, or <button type="button" className="inline-button" onClick={browse}>browse files</button>.</p>
        <span className="upload-constraints">PDF · up to 10 MiB · 200 pages</span>
      </div>
      <div className="upload-actions">
        {file && <div className="selected-file">
          <span className="file-badge">PDF</span>
          <span className="selected-file-copy"><strong>{file.name}</strong><span>{formatSize(file.size)}</span></span>
          <button type="button" className="icon-button" aria-label="Remove selected PDF" disabled={busy} onClick={() => { setFile(null); if (input.current) input.current.value = ""; }}><X size={14} /></button>
        </div>}
        <button className="primary upload-submit" disabled={!file || busy}>
          {busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <UploadCloud size={16} aria-hidden="true" />}
          {busy ? "Uploading…" : "Upload"}
        </button>
      </div>
    </div>
    {(busy || (progress !== null && progress < 100)) && <div className="upload-progress">
      <div className="progress-track" role="progressbar" aria-label="PDF transfer" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined}>
        <span style={{ width: progress === null ? "38%" : `${progress}%` }} className={progress === null ? "indeterminate" : ""} /></div>
      <span>{progress === 100 ? "Waiting for upload acceptance…" : progress === null ? "Preparing upload…" : `Uploading ${Math.round(progress)}%`}</span>
    </div>}
    {error && <p className="upload-message error" role="alert"><CircleAlert size={15} aria-hidden="true" />{error}</p>}
    {accepted && <p className="upload-message success" role="status"><CheckCircle2 size={15} aria-hidden="true" />Upload accepted. Indexing will start automatically.</p>}
  </form>;
}

function Chat({ chat, mode, heading, onBack, onTurn, onSource, onReadOnly, onPurged, onSessionEnd, newChat }: {
  chat: Conversation; mode: Identity["provider"]; heading: React.RefObject<HTMLHeadingElement | null>; onBack: () => void;
  onTurn: (turn: Turn) => void; onSource: (event: MouseEvent<HTMLButtonElement>, source: Citation) => void;
  onReadOnly: () => void; onPurged: () => void; onSessionEnd: () => void; newChat: React.ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<{ id: string; question: string } | null>(null);
  const [failed, setFailed] = useState<{ id: string; question: string } | null>(null);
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
  function submitDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || chat.readOnly) return;
    const question = draft.trim();
    if (!question) return;
    void send(failed?.question === draft ? failed : { id: crypto.randomUUID(), question });
  }
  function draftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }
  function suggest(question: string) {
    setDraft(question);
    requestAnimationFrame(() => composer.current?.focus());
  }

  return <>
    <header className="chat-header">
      <div className="reading-width">
        <button className="back-button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> All chats</button>
        <div className="chat-title-row">
          <div className="chat-title-copy">
            <h1 ref={heading} tabIndex={-1}>{chat.title}</h1>
            <div className="chat-meta-row">
              {mode === "mock" && <span className="meta-chip"><Sparkles size={13} aria-hidden="true" /><span>Offline mock mode</span></span>}
              {mode === "disabled" && <span className="meta-chip warning"><CircleAlert size={13} aria-hidden="true" /><span>Live answers unavailable</span></span>}
              {chat.readOnly && <span className="meta-chip muted"><LockKeyhole size={13} aria-hidden="true" /><span>Read-only</span></span>}
              <details className="bindings"><summary>{chat.scope.length} {chat.scope.length === 1 ? "document" : "documents"} in this chat</summary>
                <ul>{chat.scope.map((item) => <li key={item.id}>{item.title} <span className="metadata">v{item.version}</span></li>)}</ul></details>
            </div>
          </div>
          <div className="chat-header-actions">{newChat}</div>
        </div>
      </div>
    </header>
    <div className="transcript"><div className="reading-width">
      {chat.readOnly && <div className="readonly-strip"><span className="readonly-strip-icon"><LockKeyhole size={16} aria-hidden="true" /></span>
        <div><strong>Historical conversation</strong><p>This chat is read-only. Its original citations remain available. Start a fresh chat to ask about current documents.</p></div></div>}
      {!chat.turns.length && !pending && !failed && !chat.readOnly && <div className="chat-empty">
        <span className="empty-mark"><Sparkles size={22} aria-hidden="true" /></span>
        <p className="eyebrow">Grounded in your library</p>
        <h2>Ask your documents anything</h2>
        <p>Every answer is drawn from your PDFs and linked to the original page.</p>
        <div className="suggestions">
          <button className="suggestion" onClick={() => suggest("What are the main findings?")}>What are the main findings?</button>
          <button className="suggestion" onClick={() => suggest("Summarize the key points in these documents.")}>Summarize the key points</button>
          <button className="suggestion" onClick={() => suggest("What evidence supports the conclusion?")}>Find the supporting evidence</button>
        </div>
      </div>}
      {chat.turns.map((turn) => <article key={turn.id} className="exchange">
        <div className="user-message"><p className="message-label">You</p><p className="question">{turn.question}</p></div>
        <div className="assistant-message">
          <span className="assistant-avatar" aria-hidden="true"><BrandGlyph /></span>
          <div className="assistant-content">
            <p className="message-label">ViralLens {turn.answer.status !== "answered" && <span className="answer-status">{turn.answer.status === "insufficient_evidence" ? "Insufficient evidence" : "Needs clarification"}</span>}</p>
            {turn.answer.claims.map((claim, index) => <div className="claim" key={index}><p>{claim}</p>
              <div className="citations">{turn.citations.filter((item) => item.claim === index).map((item) =>
                <button key={item.id} className="citation" onClick={(event) => onSource(event, item)}
                  aria-label={`Open ${item.filename}, version ${item.version}, page ${item.page}`}>
                  <FileText size={13} aria-hidden="true" /><span>Page {item.page}</span><ChevronRight size={12} aria-hidden="true" /></button>)}</div>
            </div>)}
          </div>
        </div>
      </article>)}
      {(pending || failed) && !chat.readOnly && <article className="exchange">
        <div className="user-message"><p className="message-label">You</p><p className="question">{(pending ?? failed)?.question}</p></div>
        {pending && <div className="assistant-message pending-message"><span className="assistant-avatar" aria-hidden="true"><BrandGlyph /></span>
          <div className="assistant-content"><p className="message-label">ViralLens</p>
            <p className="pending-status" role="status"><LoaderCircle className="spin" size={15} aria-hidden="true" /> Finding sources and preparing an answer</p>
            <div className="answer-skeleton" aria-hidden="true"><span /><span /><span className="short" /></div>
          </div></div>}
      </article>}
      <div ref={bottom} />
    </div></div>
    <div className="composer-dock"><div className="reading-width">
      <span className="sr-only" role="status">{announcement}</span>
      {error && <p className="composer-alert" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>{error}</span></p>}
      {chat.readOnly ? <div className="readonly-composer"><LockKeyhole size={16} aria-hidden="true" /><span>This conversation is preserved for reference. Its citations remain available.</span></div> :
        <form className="composer" onSubmit={submitDraft}>
          <label className="sr-only" htmlFor="question">Question</label>
          <div className="composer-card">
            <textarea ref={composer} id="question" rows={2} maxLength={1000} placeholder="Ask a question about your documents…"
              disabled={Boolean(pending)} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={draftKeyDown} />
            <div className="composer-bar">
              <span className="composer-hint"><ShieldCheck size={13} aria-hidden="true" /> Answers cite the original page</span>
              <button aria-label={failed?.question === draft ? "Retry question" : "Send question"} className="primary send-button"
                disabled={Boolean(pending) || !draft.trim()}>{pending ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}</button>
            </div>
          </div>
        </form>}
      <p className="composer-foot">{chat.readOnly ? "Start a new chat to ask about current documents." : "Enter to send · Shift + Enter for a new line"}</p>
    </div></div>
  </>;
}

function BrandGlyph() {
  return <svg viewBox="0 0 24 24" className="assistant-glyph" aria-hidden="true">
    <circle cx="12" cy="12" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M12 5.6v2.1M12 16.3v2.1M5.6 12h2.1M16.3 12h2.1" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.1" opacity=".62" />
    <circle cx="12" cy="12" r="1.35" fill="#34D399" />
  </svg>;
}
