import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { conversations } from "../../apps/api/src/conversations.ts";
import { createEncoder } from "../../packages/server/src/encoder.ts";
import { database, transaction } from "../../packages/server/src/runtime-db.ts";
import { fixturePdf } from "../g2/fixtures.ts";
import { ready, register } from "./http.ts";

assert.match(process.env.G3_ISOLATED_PROJECT ?? "", /^virallens-g3-[a-f0-9]{12}$/);
await ready("mock");
const admin=database(process.env.MIGRATION_DATABASE_URL!);
const api=database(process.env.API_DATABASE_URL!);
const encoder=createEncoder();
const sql:number[]=[];
let retrievalPlanInput: {query:string; args:unknown[]} | undefined;
const timed=new Proxy(api,{
  get(target,property) {
    const value=Reflect.get(target,property);
    if(property==="query") return async (query:string,args:unknown[])=>{
      const start=performance.now();
      try { return await target.query(query,args); }
      finally {
        if (query.startsWith("WITH keyword")) {
          sql.push(performance.now()-start);
          retrievalPlanInput={query,args};
        }
      }
    };
    return typeof value==="function" ? value.bind(target) : value;
  },
});
const rank = (values:number[]) => {
  const sorted=values.toSorted((a,b)=>a-b);
  const quantile=(p:number)=>Number(sorted[Math.ceil((sorted.length)*p)-1].toFixed(2));
  return {n:sorted.length,p50:quantile(.5),p95:quantile(.95)};
};
const cgroup=async (name:string)=>readFile("/sys/fs/cgroup/"+name,"utf8").then(x=>x.trim(),()=>null);
function vectors() {
  return Array.from({length:32},(_,row)=>{
    const values=Array.from({length:384},(_,col)=>Math.sin((row+1)*(col+.5)));
    const norm=Math.hypot(...values);
    return values.map(value=>Number((value/norm).toFixed(7)));
  });
}
const pdf=Buffer.from(fixturePdf(["Synthetic benchmark fixture."]));
const embeddings=JSON.stringify(vectors());
const docs:string[]=[];
const question="What is the measured Orchid facility inspection total for the synthetic operating period?";
const rowsPerVersion=1500;
const batch=30;
const fullScopeConcurrentOnly=process.argv.includes("--full-scope-concurrent-only");

try {
  await encoder.ready;
  const user=await register();
  const ingester=await register();
  console.log("G3 PERF seed start");
  for(let i=0;i<20;i++){
    const id=randomUUID(), version=randomUUID();
    docs.push(id);
    await transaction(admin,async client=>{
      await client.query("INSERT INTO documents VALUES ($1,$2,$3,$4)",[id,user.owner.id,"Bench fixture "+i,version]);
      await client.query(`INSERT INTO document_versions
        (id,owner_id,document_id,number,filename,byte_count,sha256,state,job_id,encoder_revision,page_count,indexed_at)
        VALUES ($1,$2,$3,1,'fixture.pdf',$4,$5,'ready',$6,'fixture',150,now())`,
      [version,user.owner.id,id,pdf.length,Buffer.alloc(32),randomUUID()]);
      await client.query("INSERT INTO document_files VALUES ($1,$2,$3,$4)",[user.owner.id,id,version,pdf]);
      await client.query(`INSERT INTO document_pages SELECT $1,$2,$3,page,'Synthetic inspection','[]'
        FROM generate_series(1,150) AS page`,[user.owner.id,id,version]);
      await client.query(`INSERT INTO document_chunks (owner_id,document_id,version_id,page,ordinal,kind,body,embedding)
        SELECT $1,$2,$3,1+j/10,j%10,'text',
          'Orchid facility inspection synthetic operating period count ' || j || '. ' || repeat('Inspection data period. ',12),
          (($4::jsonb -> (j % 32))::text::vector)
        FROM generate_series(0,1499) AS j`,[user.owner.id,id,version,embeddings]);
    });
  }
  await admin.query("ANALYZE lens.document_chunks");
  const llm={async generate(_question:string,_history:string,_evidence:unknown,check:()=>Promise<void>) {
    await check();
    return JSON.stringify({status:"insufficient_evidence",claims:[]});
  }};
  const app=conversations(timed,encoder,llm);
  const baseCpu=await cgroup("cpu.stat");
  const loadPdf=fixturePdf(Array.from({length:200},(_,i)=>
    `Synthetic ingestion page ${i+1}.\n`+"Canonical orchid inspection log sample values for this workload.\n".repeat(41)),9*1024*1024);
  assert.ok(loadPdf.length<10*1024*1024);
  async function activeUploads(uploads:{id:string}[]) {
    const states=await Promise.all(uploads.map(async upload=>
      (await ingester.call("/documents/"+upload.id)).json()));
    return states.map(item=>item.state==="pending" && item.status!=="Queued");
  }
  for(const depth of fullScopeConcurrentOnly ? [20] : [1,5,20]){
    const chat=await app.create(user.owner.id,docs.slice(0,depth));
    await app.answer(user.owner.id,chat.id,randomUUID(),question);
    for(let i=0;i<3;i++) await app.answer(user.owner.id,chat.id,randomUUID(),question);
    for(const concurrent of fullScopeConcurrentOnly ? [true] : [false,true]){
      const uploads:{id:string}[]=[];
      if(concurrent){
        for(let i=0;i<3;i++) uploads.push(await ingester.upload(`synthetic-near-limit-${i+1}.pdf`,loadPdf));
        const deadline=Date.now()+35_000;
        let started=false;
        while(Date.now()<deadline && !started){
          started=(await activeUploads(uploads)).some(Boolean);
          if(!started) await delay(80);
        }
        assert.ok(started,"Wait for active indexing before concurrent measurements");
      }
      console.log(`G3 PERF sample start ${new Date().toISOString()} documents=${depth} concurrent=${concurrent}`);
      const wall:number[]=[];
      const overlapWall:number[]=[];
      const overlapSql:number[]=[];
      const sqlOffset=sql.length;
      let overlap=0;
      let timedOutTurns=0;
      for(let trial=0;trial<batch;trial++){
        const before=concurrent ? await activeUploads(uploads) : [];
        const turnSqlOffset=sql.length;
        const start=performance.now();
        try {
          await app.answer(user.owner.id,chat.id,randomUUID(),question+" Sample "+trial+".");
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code!=="57014") throw error;
          timedOutTurns++;
        }
        wall.push(performance.now()-start);
        if(before.some(Boolean)) {
          const after=await activeUploads(uploads);
          if(before.some((active,index)=>active && after[index])) {
            overlap++;
            overlapWall.push(wall[wall.length-1]);
            overlapSql.push(...sql.slice(turnSqlOffset));
          }
        }
      }
      console.log(JSON.stringify({documents:depth,eligibleChunks:depth*rowsPerVersion,concurrent,fullyOverlappingTurns:overlap,timedOutTurns,
        turnMs:rank(wall),sqlMs:rank(sql.slice(sqlOffset)),rssBytes:process.memoryUsage().rss,
        overlappingTurnMs:overlap ? rank(overlapWall) : null, overlappingSqlMs:overlap ? rank(overlapSql) : null,
        endedUtc:new Date().toISOString(),
        fixtureCgroupCurrentBytes:await cgroup("memory.current")}));
      if(timedOutTurns) process.exitCode=1;
      if(concurrent){
        assert.ok(overlap>0,"Concurrent ingestion must overlap at least one complete measured turn");
        for(const upload of uploads) {
          await ingester.index(upload.id);
          await ingester.call("/documents/"+upload.id,"DELETE",null,204);
        }
      }
    }
  }
  console.log(JSON.stringify({kind:"workload",chunksPerVersion:rowsPerVersion,versions:20,queriesPerWarmTurn:2,measuredTurnsPerCell:batch,
    ingestionPdfBytes:loadPdf.length,ingestionPages:200,ingestionPdfsPerConcurrentCell:3,cgroupCpuStart:baseCpu,cgroupCpuEnd:await cgroup("cpu.stat"),
    cgroupPeakBytes:await cgroup("memory.peak")}));
  assert.ok(retrievalPlanInput);
  const explained=await api.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+retrievalPlanInput.query,retrievalPlanInput.args);
  type Node={"Node Type":string;"Actual Rows":number;"Actual Loops":number;"Shared Hit Blocks":number;
    "Shared Read Blocks":number;"Temp Written Blocks":number;"Actual Total Time":number;Plans?:Node[]};
  function summarize(node:Node):object {
    return {node:node["Node Type"],rows:node["Actual Rows"],loops:node["Actual Loops"],ms:node["Actual Total Time"],
      hitBlocks:node["Shared Hit Blocks"],readBlocks:node["Shared Read Blocks"],tempWrites:node["Temp Written Blocks"],children:node.Plans?.map(summarize)};
  }
  const plan=explained.rows[0]["QUERY PLAN"][0];
  console.log(JSON.stringify({kind:"full-scope-plan",executionMs:plan["Execution Time"],plan:summarize(plan.Plan)}));
} finally {
  await Promise.all([admin.end(),api.end(),encoder.ready.then(x=>x.dispose())]);
}
