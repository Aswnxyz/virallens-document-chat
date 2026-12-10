import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { HttpError } from "./http.ts";
import type { database } from "../../../packages/server/src/runtime-db.ts";

const sessionMs = 7 * 86400_000;
const cookie = "vl_session";
const hash = (token: string) => createHash("sha256").update(token).digest();

export function credentials(body: unknown) {
  if (!body || typeof body !== "object" || !("email" in body) || !("password" in body) ||
      typeof body.email !== "string" || typeof body.password !== "string") throw new HttpError(400, "INVALID_CREDENTIALS");
  const email = body.email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      body.password.length < 12 || Buffer.byteLength(body.password) > 256) throw new HttpError(400, "INVALID_CREDENTIALS");
  return { email, password: body.password };
}

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

export async function passwordHash(password: string) {
  const salt = randomBytes(16);
  const digest = await scrypt(password, salt);
  return salt.toString("hex") + ":" + digest.toString("hex");
}

export async function passwordMatches(password: string, stored?: string) {
  const [salt, digest] = stored?.split(":") ?? ["00".repeat(16), "00".repeat(64)];
  const match = timingSafeEqual(await scrypt(password, Buffer.from(salt, "hex")), Buffer.from(digest, "hex"));
  return Boolean(stored && match);
}

function sessionDigest(req: Request) {
  for (const item of req.headers.cookie?.split(";") ?? []) {
    const [key, token] = item.trim().split("=");
    if (key === cookie && /^[\w-]{43}$/.test(token ?? "")) return hash(token);
  }
  return null;
}

export function sessions(pool: ReturnType<typeof database>, secure: boolean) {
  const options = { httpOnly: true, secure, sameSite: "lax" as const, path: "/" };
  return {
    async lookup(req: Request) {
      const digest = sessionDigest(req);
      if (!digest) return null;
      const { rows } = await pool.query(`SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.owner_id
        WHERE s.digest=$1 AND s.expires_at > now()`, [digest]);
      return (rows[0] ?? null) as { id: string; email: string } | null;
    },
    async issue(req: Request, res: Response, owner: string) {
      const token = randomBytes(32).toString("base64url");
      const previous = sessionDigest(req);
      if (previous) await pool.query("DELETE FROM sessions WHERE digest=$1 AND owner_id=$2", [previous, owner]);
      await pool.query("INSERT INTO sessions VALUES ($1,$2,$3)", [hash(token), owner, new Date(Date.now() + sessionMs)]);
      res.cookie(cookie, token, { ...options, maxAge: sessionMs });
    },
    async revoke(req: Request, res: Response, owner: string) {
      await pool.query("DELETE FROM sessions WHERE digest=$1 AND owner_id=$2", [sessionDigest(req), owner]);
      res.clearCookie(cookie, options);
    },
  };
}
