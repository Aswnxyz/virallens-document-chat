import type { PoolClient } from "pg";
import type { Turn } from "../../../packages/shared/src/g1.ts";
import { validId } from "../../../packages/shared/src/g1.ts";
import type { createEncoder } from "../../../packages/server/src/encoder.ts";
import { type database, lockOwner, transaction } from "../../../packages/server/src/runtime-db.ts";
import { HttpError } from "./http.ts";
import type { provider } from "./provider.ts";
import { type Candidate, contextFor, evidenceFor, unanswered, validateAnswer } from "./rag.ts";

const stale = `EXISTS (
  SELECT 1 FROM conversation_documents cd
  JOIN documents d ON d.owner_id=cd.owner_id AND d.id=cd.document_id
  JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(cd.owner_id,cd.document_id,cd.version_id)
  WHERE cd.owner_id=c.owner_id AND cd.conversation_id=c.id AND (d.latest_id<>cd.version_id OR v.state<>'ready')
)`;

const turnSql = `SELECT u.turn_id AS id, u.body #>> '{}' AS question, a.body AS answer,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'quote',s.quote, 'claim',s.claim,
    'version',v.number, 'filename',v.filename, 'page', ch.page, 'historical',v.state='superseded') ORDER BY s.claim,s.id)
    FROM message_citations s
    JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(s.owner_id,s.document_id,s.version_id)
    JOIN document_chunks ch ON (ch.owner_id,ch.document_id,ch.version_id,ch.id)=(s.owner_id,s.document_id,s.version_id,s.chunk_id)
    WHERE (s.owner_id,s.conversation_id,s.message_id)=(a.owner_id,a.conversation_id,a.id)), '[]') AS citations
  FROM messages u JOIN messages a ON (a.owner_id,a.conversation_id,a.turn_id)=(u.owner_id,u.conversation_id,u.turn_id)
  WHERE u.owner_id=$1 AND u.conversation_id=$2 AND u.role='user' AND a.role='assistant'`;

export function conversations(pool: ReturnType<typeof database>, encoder: Pick<ReturnType<typeof createEncoder>, "tokens" | "embed">,
  llm: Pick<ReturnType<typeof provider>, "generate">) {
  const active = new Set<string>();
  async function scope(owner: string, id: string, client: typeof pool | PoolClient = pool) {
    const { rows } = await client.query(`SELECT c.id,c.title,${stale} AS "readOnly" FROM conversations c
      WHERE c.owner_id=$1 AND c.id=$2`, [owner, id]);
    if (!rows[0]) throw new HttpError(404, "CONVERSATION_NOT_FOUND");
    return rows[0];
  }
  async function check(owner: string, id: string, client?: PoolClient) {
    if ((await scope(owner, id, client)).readOnly) throw new HttpError(409, "CONVERSATION_READ_ONLY");
  }

  async function retrieve(owner: string, id: string, text: string, vector: number[]) {
    const { rows } = await pool.query(`WITH keyword AS MATERIALIZED (
      SELECT to_tsquery('simple', coalesce(string_agg(quote_literal(term), '|'), '')) AS q,
        $4::vector AS query_vector
      FROM unnest(tsvector_to_array(to_tsvector('simple',$3))) AS words(term)
    ),
      scope AS MATERIALIZED (
        SELECT cd.owner_id,cd.document_id,cd.version_id,v.filename
        FROM conversation_documents cd
        JOIN documents d ON d.owner_id=cd.owner_id AND d.id=cd.document_id AND d.latest_id=cd.version_id
        JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(cd.owner_id,cd.document_id,cd.version_id) AND v.state='ready'
        WHERE cd.owner_id=$1 AND cd.conversation_id=$2
      ),
      candidates AS MATERIALIZED (
        SELECT ch.id,scope.owner_id,scope.document_id AS document,scope.version_id AS version,scope.filename,
          1-(ch.embedding <=> query_vector) AS cosine, ch.search @@ q AS keyword, ts_rank_cd(ch.search,q) AS rank
        FROM scope JOIN document_chunks ch
          ON (ch.owner_id,ch.document_id,ch.version_id)=(scope.owner_id,scope.document_id,scope.version_id)
        CROSS JOIN keyword
      ), semantic AS (
        SELECT *, 'semantic' AS modality FROM candidates ORDER BY cosine DESC,id LIMIT 20
      ), lexical AS (
        SELECT *, 'lexical' AS modality FROM candidates WHERE keyword ORDER BY rank DESC,id LIMIT 20
      ), selected AS (
        SELECT * FROM semantic UNION ALL SELECT * FROM lexical
      )
      SELECT selected.id,selected.document,selected.version,ch.body,ch.page,selected.filename,
        selected.cosine,selected.keyword,selected.rank,selected.modality
      FROM selected JOIN document_chunks ch
        ON (ch.owner_id,ch.document_id,ch.version_id,ch.id)=(selected.owner_id,selected.document,selected.version,selected.id)
      ORDER BY selected.modality,selected.rank DESC,selected.cosine DESC,selected.id`, [owner, id, text, JSON.stringify(vector)]);
    const semantic = rows.filter((row) => row.modality === "semantic")
      .sort((a, b) => b.cosine - a.cosine || a.id.localeCompare(b.id)) as Candidate[];
    const lexical = rows.filter((row) => row.modality === "lexical")
      .sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id)) as Candidate[];
    return [semantic, lexical];
  }

  async function previous(owner: string, id: string, turn: string, question: string, client: typeof pool | PoolClient = pool) {
    const { rows } = await client.query(turnSql + " AND u.turn_id=$3", [owner, id, turn]);
    const saved = rows[0] as Turn | undefined;
    if (saved && saved.question !== question) throw new HttpError(409, "TURN_ID_REUSED");
    return saved;
  }

  return {
    async list(owner: string) {
      const { rows } = await pool.query(`SELECT c.id,c.title,c.updated_at AS "updatedAt", ${stale} AS "readOnly"
        FROM conversations c WHERE c.owner_id=$1 ORDER BY c.updated_at DESC,c.id LIMIT 50`, [owner]);
      return rows;
    },
    async create(owner: string, ids: unknown) {
      if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 20 || !ids.every(validId) ||
          new Set(ids.map((id) => id.toLowerCase())).size !== ids.length)) throw new HttpError(400, "INVALID_SCOPE");
      return transaction(pool, async (client) => {
        await lockOwner(client, owner);
        const { rows } = await client.query(`SELECT d.id,d.latest_id,d.title FROM documents d
          JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(d.owner_id,d.id,d.latest_id)
          WHERE d.owner_id=$1 AND v.state='ready' AND ($2::uuid[] IS NULL OR d.id=ANY($2))
          ORDER BY d.title,d.id`, [owner, ids ?? null]);
        if (!rows.length || (Array.isArray(ids) && ids.length !== rows.length)) throw new HttpError(409, "SCOPE_UNAVAILABLE");
        const title = rows.length === 1 ? rows[0].title : `Chat across ${rows.length} documents`;
        const { rows: [created] } = await client.query("INSERT INTO conversations (owner_id,title) VALUES ($1,$2) RETURNING id,title", [owner, title]);
        for (const doc of rows) {
          await client.query("INSERT INTO conversation_documents VALUES ($1,$2,$3,$4)", [owner, created.id, doc.id, doc.latest_id]);
        }
        return created;
      });
    },
    async detail(owner: string, id: string) {
      const chat = await scope(owner, id);
      const [{ rows: bindings }, { rows: turns }] = await Promise.all([
        pool.query(`SELECT d.id,d.title,v.number AS version FROM conversation_documents cd
          JOIN documents d ON (d.owner_id,d.id)=(cd.owner_id,cd.document_id)
          JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(cd.owner_id,cd.document_id,cd.version_id)
          WHERE cd.owner_id=$1 AND cd.conversation_id=$2 ORDER BY d.title,d.id`, [owner, id]),
        pool.query(turnSql + " ORDER BY u.created_at,u.id", [owner, id]),
      ]);
      return { ...chat, scope: bindings, turns };
    },
    async answer(owner: string, id: string, turn: string, question: string) {
      await scope(owner, id);
      const saved = await previous(owner, id, turn, question);
      if (saved) return saved;
      if (active.has(owner)) throw new HttpError(429, "TURN_IN_PROGRESS", "2");
      if (active.size >= 8) throw new HttpError(429, "CHAT_BUSY", "2");
      active.add(owner);
      try {
        const replay = await previous(owner, id, turn, question);
        if (replay) return replay;
        await check(owner, id);
        const { rows } = await pool.query(`SELECT u.body #>> '{}' AS question, a.body AS answer
          FROM messages u JOIN messages a ON (a.owner_id,a.conversation_id,a.turn_id)=(u.owner_id,u.conversation_id,u.turn_id)
          WHERE u.owner_id=$1 AND u.conversation_id=$2 AND u.role='user' AND a.role='assistant'
          ORDER BY u.created_at DESC,u.id DESC LIMIT 2`, [owner, id]);
        const history = await contextFor(question, rows.map((row) =>
          JSON.stringify({ question: row.question, claims: row.answer.claims.join(" ").slice(0, 220) })).join("\n"), encoder.tokens);
        const queries = history ? [question, question + "\n" + history] : [question];
        const vectors = await encoder.embed(queries);
        const results = await Promise.all(queries.map((text, index) => retrieve(owner, id, text, vectors[index])));
        const evidence = evidenceFor(results.flatMap((modalities, i) =>
          modalities.map((candidates) => ({ weight: i === 0 ? 2 : 1, candidates }))));
        const result = evidence.length
          ? validateAnswer(await llm.generate(question, history, evidence, () => check(owner, id)), evidence)
          : { answer: unanswered("insufficient_evidence"), matches: [] };
        return transaction(pool, async (client) => {
          await lockOwner(client, owner);
          await check(owner, id, client);
          const duplicate = await previous(owner, id, turn, question, client);
          if (duplicate) return duplicate;
          await client.query("INSERT INTO messages (owner_id,conversation_id,turn_id,role,body) VALUES ($1,$2,$3,'user',$4)",
            [owner, id, turn, JSON.stringify(question)]);
          const { rows: [message] } = await client.query(`INSERT INTO messages (owner_id,conversation_id,turn_id,role,body)
            VALUES ($1,$2,$3,'assistant',$4) RETURNING id`, [owner, id, turn, JSON.stringify(result.answer)]);
          for (const { source, claim, quote } of result.matches) {
            await client.query(`INSERT INTO message_citations (owner_id,conversation_id,message_id,document_id,version_id,chunk_id,claim,quote)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [owner, id, message.id, source.document, source.version, source.id, claim, quote]);
          }
          await client.query("UPDATE conversations SET updated_at=now() WHERE owner_id=$1 AND id=$2", [owner, id]);
          const persisted = await previous(owner, id, turn, question, client);
          if (!persisted) throw new Error("TURN_PERSISTENCE_FAILED");
          return persisted;
        });
      } finally { active.delete(owner); }
    },
    async file(owner: string, conversation: string, citation: string) {
      const { rows } = await pool.query(`SELECT v.filename,f.body FROM message_citations s
        JOIN messages m ON (m.owner_id,m.conversation_id,m.id)=(s.owner_id,s.conversation_id,s.message_id) AND m.role='assistant'
        JOIN conversation_documents cd ON (cd.owner_id,cd.conversation_id,cd.document_id,cd.version_id)=
          (s.owner_id,s.conversation_id,s.document_id,s.version_id)
        JOIN documents d ON (d.owner_id,d.id)=(cd.owner_id,cd.document_id)
        JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(cd.owner_id,cd.document_id,cd.version_id)
        JOIN document_chunks ch ON (ch.owner_id,ch.document_id,ch.version_id,ch.id)=(s.owner_id,s.document_id,s.version_id,s.chunk_id)
        JOIN document_files f ON (f.owner_id,f.document_id,f.version_id)=(v.owner_id,v.document_id,v.id)
        WHERE s.owner_id=$1 AND s.conversation_id=$2 AND s.id=$3 AND
          ((d.latest_id=v.id AND v.state='ready') OR (v.state='superseded' AND v.indexed_at IS NOT NULL))`, [owner, conversation, citation]);
      if (!rows[0]) throw new HttpError(404, "CITATION_NOT_FOUND");
      return rows[0];
    },
  };
}
