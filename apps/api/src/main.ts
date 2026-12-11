import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { createEncoder } from "../../../packages/server/src/encoder.ts";
import { database, queue } from "../../../packages/server/src/runtime-db.ts";
import { validId } from "../../../packages/shared/src/g1.ts";
import { credentials, passwordHash, passwordMatches, sessions } from "./auth.ts";
import { conversations } from "./conversations.ts";
import { documents, readUpload } from "./documents.ts";
import { HttpError, limiter, sendPdf } from "./http.ts";
import { provider } from "./provider.ts";
import { reserveDispatch } from "./provider-budget.ts";

const origin = new URL(process.env.APP_ORIGIN!).origin;
const url = process.env.API_DATABASE_URL!;
const pool = database(url);
const boss = queue(url, "api");
const encoder = createEncoder();
const llm = provider(process.env, fetch, () => reserveDispatch(pool));
const auth = sessions(pool, process.env.COOKIE_SECURE === "true" || origin.startsWith("https:"));
const library = documents(pool, boss);
const chats = conversations(pool, encoder, llm);

const app = express();
app.disable("x-powered-by");
app.disable("etag");
app.set("trust proxy", 1);
app.use((_req, res, next) => {
  res.locals.requestId = randomUUID();
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Request-ID": res.locals.requestId });
  next();
});
app.get("/health/live", (_req, res) => { res.json({ status: "live" }); });
app.get("/health/ready", async (_req, res) => {
  await Promise.all([pool.query("SELECT 1 FROM lens.users LIMIT 0"), encoder.ready]);
  res.json({ status: "ready", provider: llm.mode });
});

const api = express.Router();
const json = express.json({ limit: "8kb" });
const authLimit = limiter(12, 60_000);
const localAuthLimit = limiter(8, 60_000);
const chatLimit = limiter(15, 60_000);
const uploadLimit = limiter(6, 60_000);
let activeAuth = 0;
let activeUploads = 0;

api.use((req, _res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("origin") !== origin) {
    throw new HttpError(403, "ORIGIN_REQUIRED");
  }
  next();
});
for (const action of ["register", "login"] as const) {
  api.post("/auth/" + action, json, async (req, res) => {
    const { email, password } = credentials(req.body);
    authLimit(req.ip ?? "local");
    localAuthLimit(email);
    if (activeAuth >= 2) throw new HttpError(429, "AUTH_BUSY", "2");
    activeAuth++;
    try {
      let user: { id: string; email: string };
      if (action === "register") {
        const { rows } = await pool.query(`INSERT INTO users (email,password_hash) VALUES ($1,$2)
          ON CONFLICT (email) DO NOTHING RETURNING id,email`, [email, await passwordHash(password)]);
        if (!rows[0]) throw new HttpError(409, "EMAIL_IN_USE");
        user = rows[0];
      } else {
        const { rows: [row] } = await pool.query("SELECT id,email,password_hash FROM users WHERE email=$1", [email]);
        if (!await passwordMatches(password, row?.password_hash)) throw new HttpError(401, "INCORRECT_LOGIN");
        user = { id: row.id, email: row.email };
      }
      await auth.issue(req, res, user.id);
      res.status(action === "register" ? 201 : 200).json({ ...user, provider: llm.mode });
    } finally { activeAuth--; }
  });
}
api.use(async (req, res, next) => {
  const user = await auth.lookup(req);
  if (!user) throw new HttpError(401, "SIGN_IN_REQUIRED");
  res.locals.user = user;
  next();
});
api.get("/auth/me", (_req, res) => { res.json({ ...res.locals.user, provider: llm.mode }); });
api.post("/auth/logout", async (req, res) => {
  await auth.revoke(req, res, res.locals.user.id);
  res.status(204).end();
});
api.get("/documents", async (req, res) => {
  const search = typeof req.query.q === "string" ? req.query.q.slice(0, 160) : "";
  const offset = typeof req.query.offset === "string" && /^\d{1,2}$/.test(req.query.offset) ? Number(req.query.offset) : 0;
  res.json(await library.list(res.locals.user.id, search, offset));
});
function acceptUpload(replacement: boolean): RequestHandler {
  return async (req, res) => {
    const owner = res.locals.user.id;
    const id = req.params.id;
    if (replacement && !validId(id)) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
    uploadLimit(owner);
    if (activeUploads >= 2) throw new HttpError(429, "UPLOAD_BUSY", "3");
    activeUploads++;
    try {
      const upload = await readUpload(req, replacement);
      const accepted = replacement && validId(id) ? await library.replace(owner, id, upload) : await library.upload(owner, upload);
      res.status(202).json(accepted);
    } finally { activeUploads--; }
  };
}
api.post("/documents", acceptUpload(false));
api.post("/documents/:id/versions", acceptUpload(true));
api.get("/documents/:id", async (req, res) => {
  const [document] = validId(req.params.id) ? await library.list(res.locals.user.id, "", 0, req.params.id) : [];
  if (!document) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
  res.json(document);
});
api.get("/documents/:id/versions", async (req, res) => {
  if (!validId(req.params.id)) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
  res.json(await library.versions(res.locals.user.id, req.params.id));
});
api.get("/documents/:id/versions/:versionId/file", async (req, res) => {
  if (!validId(req.params.id) || !validId(req.params.versionId)) throw new HttpError(404, "DOCUMENT_FILE_NOT_FOUND");
  const file = await library.file(res.locals.user.id, req.params.id, req.params.versionId);
  sendPdf(res, file.body, file.filename);
});
api.post("/documents/:id/versions/:versionId/retry", async (req, res) => {
  if (!validId(req.params.id) || !validId(req.params.versionId)) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
  uploadLimit(res.locals.user.id);
  res.status(202).json(await library.retry(res.locals.user.id, req.params.id, req.params.versionId));
});
api.delete("/documents/:id", async (req, res) => {
  if (!validId(req.params.id)) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
  await library.remove(res.locals.user.id, req.params.id);
  res.status(204).end();
});
api.get("/conversations", async (_req, res) => { res.json(await chats.list(res.locals.user.id)); });
api.post("/conversations", json, async (req, res) => {
  res.status(201).json(await chats.create(res.locals.user.id, req.body?.documentIds));
});
api.get("/conversations/:id", async (req, res) => {
  if (!validId(req.params.id)) throw new HttpError(404, "CONVERSATION_NOT_FOUND");
  res.json(await chats.detail(res.locals.user.id, req.params.id));
});
api.post("/conversations/:id/messages", json, async (req, res) => {
  const owner = res.locals.user.id;
  if (!validId(req.params.id)) throw new HttpError(404, "CONVERSATION_NOT_FOUND");
  const { turnId, question } = req.body ?? {};
  if (!validId(turnId) || typeof question !== "string" || !question.trim() || question.length > 1000 ||
      question.includes("\0") || !question.isWellFormed()) throw new HttpError(400, "INVALID_QUESTION");
  chatLimit(owner);
  res.json(await chats.answer(owner, req.params.id, turnId, question));
});
api.get("/conversations/:id/citations/:citationId/file", async (req, res) => {
  if (!validId(req.params.id) || !validId(req.params.citationId)) throw new HttpError(404, "CITATION_NOT_FOUND");
  const file = await chats.file(res.locals.user.id, req.params.id, req.params.citationId);
  sendPdf(res, file.body, file.filename);
});
app.use("/api/v1", api);
app.use((_req, _res, next) => { next(new HttpError(404, "NOT_FOUND")); });
const errors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) { next(error); return; }
  const code = error instanceof HttpError ? error.code : error.type === "entity.too.large" ? "REQUEST_TOO_LARGE" :
    error.type === "entity.parse.failed" ? "INVALID_JSON" : "INTERNAL_ERROR";
  const status = error instanceof HttpError ? error.status : code === "REQUEST_TOO_LARGE" ? 413 : code === "INVALID_JSON" ? 400 : 500;
  if (status >= 500) console.error(code, res.locals.requestId);
  if (error instanceof HttpError && error.retryAfter) res.set("Retry-After", error.retryAfter);
  res.status(status).json({ code, requestId: res.locals.requestId });
};
app.use(errors);
try {
  await Promise.all([boss.start(), encoder.ready]);
  const server = app.listen(4000, "0.0.0.0");
  server.requestTimeout = 35_000;
  process.once("SIGTERM", () => {
    server.close(() => { void Promise.all([boss.stop(), pool.end()]).finally(() => process.exit()); });
  });
} catch {
  console.error("API_START_FAILED");
  await Promise.allSettled([boss.stop(), pool.end()]);
  process.exitCode = 1;
}
