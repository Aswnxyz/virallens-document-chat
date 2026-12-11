import { randomUUID } from "node:crypto";
import { expect, test, type Page, type Request } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { fixturePdf } from "../g2/fixtures.ts";
import type { Turn } from "../../packages/shared/src/g1.ts";

const origin = process.env.G3_BASE_URL;
test.skip(!origin, "Use the generated isolated G3 mock stack.");
const oldPdf = Buffer.from(fixturePdf(["Cover sheet", "Orchid survey counted exactly 31 specimens. " +
  "Synthetic observations were recorded by the field team under the same operating conditions. ".repeat(3)]));
const newPdf = Buffer.from(fixturePdf(["Cover sheet", "Orchid survey counted exactly 73 specimens."]));
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const audit = async (page: Page, stage: string) => {
  const findings = (await new AxeBuilder({ page }).withTags(tags).analyze()).violations;
  expect.soft(findings.map(item=>item.id),stage+" axe rule IDs").toEqual([]);
};

async function signup(page: Page) {
  await page.goto("/");
  await page.getByRole("button",{name:"New to ViralLens? Create an account"}).click();
  await page.getByLabel("Email").fill(`g3-browser-${randomUUID()}@example.test`);
  await page.getByLabel("Password",{exact:true}).fill("Synthetic fixture password");
  await page.getByRole("button",{name:"Create account",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Documents",exact:true})).toBeVisible();
}
async function upload(page: Page,name:string,buffer:Buffer) {
  await page.locator("#pdf-upload").setInputFiles({name,mimeType:"application/pdf",buffer});
  await page.getByRole("button",{name:"Upload",exact:true}).click();
}
async function openNew(page: Page) {
  await page.getByRole("button",{name:"Chat with orchid-fixture",exact:true}).click();
  await page.getByRole("button",{name:"Start chat",exact:true}).click();
  await expect(page.getByText("Offline mock mode",{exact:true})).toBeVisible();
}
async function ask(page: Page, question: string) {
  await page.locator("#question").fill(question);
  const response=page.waitForResponse(r=>r.url().endsWith("/messages")&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Send question"}).click();
  const answer=await response;
  expect(answer.status()).toBe(200);
  const turn=await answer.json() as Turn;
  const path=new URL(answer.url()).pathname.replace(/\/messages$/,"");
  return {turn,path};
}
async function assertOriginal(page:Page, path:string, expected:Buffer) {
  const response=await page.request.get(path,{headers:{Range:"bytes=0-4"}});
  expect(response.status()).toBe(200);
  expect(response.headers()["content-range"]).toBeUndefined();
  expect(response.headers()["cache-control"]).toBe("private, no-store");
  expect((await response.body()).equals(expected)).toBe(true);
}

test("browser workflow preserves citation lineage, tenant isolation, and deletion",async ({page,browser}) => {
  const health = await page.request.get("/health/ready");
  expect((await health.json()).provider).toBe("mock");
  await page.goto("/");
  await audit(page,"sign in");
  await signup(page);
  await upload(page,"orchid-fixture.pdf",oldPdf);
  await expect(page.locator(".document-row .ready")).toHaveText("Ready");
  await audit(page,"document library");
  await openNew(page);
  const first=await ask(page,"How many specimens did the Orchid survey count?");
  expect(first.turn.citations[0]).toMatchObject({filename:"orchid-fixture.pdf",page:2,version:1,historical:false});
  expect(first.turn.answer.claims.join(" ").includes("31")).toBe(true);
  const historical=first.path+"/citations/"+first.turn.citations[0].id+"/file";
  const follow=await ask(page,"What about the number of specimens?");
  expect(follow.turn.citations[0]).toMatchObject({page:2,version:1});
  await assertOriginal(page,historical,oldPdf);
  await page.getByRole("button",{name:"Documents",exact:true}).click();
  await page.getByRole("button",{name:"Manage orchid-fixture"}).click();
  await page.locator("#replacement-pdf").setInputFiles({name:"orchid-fixture.pdf",mimeType:"application/pdf",buffer:newPdf});
  await page.getByRole("button",{name:"Replace PDF",exact:true}).click();
  await expect(page.locator(".version-history li")).toHaveCount(2);
  await expect(page.locator(".version-history li").first().locator(".status.ready")).toHaveText("Ready");
  const superseded=page.locator(".version-history li").filter({hasText:"Superseded"});
  await expect(superseded.locator(".status.superseded")).toHaveCount(1);
  await expect(superseded.locator(".spin")).toHaveCount(0);
  await expect(superseded.locator("svg.lucide-history")).toHaveCount(1);
  let versionRequests=0;
  const countVersionRequest=(request:Request) => {
    if(request.method()==="GET" && new URL(request.url()).pathname.endsWith("/versions")) versionRequests++;
  };
  page.on("request",countVersionRequest);
  await page.waitForTimeout(3_000);
  page.off("request",countVersionRequest);
  expect(versionRequests,"superseded versions must not poll").toBe(0);
  await page.getByRole("button",{name:"Close",exact:true}).click();
  await openNew(page);
  const second=await ask(page,"How many Orchid specimens were counted?");
  expect(second.turn.answer.claims.join(" ").includes("73")).toBe(true);
  expect(second.turn.citations[0]).toMatchObject({filename:"orchid-fixture.pdf",page:2,version:2,historical:false});
  const current=second.path+"/citations/"+second.turn.citations[0].id+"/file";
  await assertOriginal(page,current,newPdf);
  await page.getByRole("button",{name:"Chats",exact:true}).first().click();
  await page.locator(".chat-row").filter({hasText:"Read-only"}).click();
  await expect(page.getByText(/This chat is read-only/)).toBeVisible();

  const visitor=await browser.newContext({baseURL:origin});
  try {
    const foreign=await visitor.newPage();
    await signup(foreign);
    expect((await foreign.request.get(historical)).status()).toBe(404);
    expect((await foreign.request.get(current)).status()).toBe(404);
    expect((await foreign.request.get(first.path)).status()).toBe(404);
    await expect(foreign.locator(".document-row")).toHaveCount(0);
  } finally { await visitor.close(); }

  const trigger=page.getByRole("button",{name:/Open orchid-fixture.pdf, version 1, page 2/}).first();
  for(const width of [1600,1440,1280,1024,640,390,320]) {
    await page.setViewportSize({width,height:width <= 390 ? 740 : 900});
    const transcript=page.locator(".transcript");
    const before=await transcript.evaluate(node=>({width:node.clientWidth,scroll:node.scrollTop}));
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Historical version 1.*Cited page 2/)).toBeVisible();
    await expect(page.getByRole("img",{name:"orchid-fixture.pdf, page 2"})).toBeVisible();
    const viewport = await page.evaluate(()=>({page:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}));
    expect.soft(viewport.content,`page reflow at ${width}`).toBeLessThanOrEqual(viewport.page);
    if(width===1280) {
      const after=await transcript.evaluate(node=>({width:node.clientWidth,scroll:node.scrollTop}));
      expect(after).toEqual(before);
      await audit(page,"source overlay at 1280");
      await page.getByRole("button",{name:"Back to chat"}).focus();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("region",{name:"Exact excerpt"})).toBeFocused();
      for(let i=0;i<4;i++) await page.keyboard.press("Tab");
      await expect(page.getByRole("region",{name:"Original PDF page"})).toBeFocused();
    }
    if(width===320) {
      await page.emulateMedia({reducedMotion:"reduce"});
      await audit(page,"source overlay at 320");
      await page.getByRole("button",{name:"Previous page"}).click();
      await expect(page.getByRole("img",{name:"orchid-fixture.pdf, page 1"})).toBeVisible();
      await page.getByRole("button",{name:"Next page"}).click();
      await page.getByRole("button",{name:"Zoom in"}).click();
      await expect(page.getByText("125%",{exact:true})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("img",{name:"orchid-fixture.pdf, page 2"})).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }

  await page.setViewportSize({width:1280,height:900});
  await page.getByRole("button",{name:"Documents",exact:true}).click();
  const longTitle="empty-fixture-"+"long-synthetic-filename-".repeat(4)+"end";
  await upload(page,longTitle+".pdf",Buffer.from(fixturePdf([""])));
  await page.setViewportSize({width:320,height:740});
  await expect(page.locator(".document-row").filter({hasText:longTitle}).locator(".failed")).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole("button",{name:"Manage orchid-fixture"}).click();
  await page.getByRole("button",{name:"Delete document…",exact:true}).click();
  await page.getByRole("button",{name:"Delete document",exact:true}).click();
  await expect(page.getByRole("button",{name:"Manage orchid-fixture"})).toHaveCount(0);
  const statuses=await Promise.all([historical,current,first.path,second.path].map(path=>page.request.get(path).then(r=>r.status())));
  expect(statuses).toEqual([404,404,404,404]);
  await page.getByRole("button",{name:"Chats",exact:true}).first().click();
  await expect(page.locator(".chat-row")).toHaveCount(0);
});
