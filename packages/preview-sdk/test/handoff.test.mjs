import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fixture } from "./fixture.mjs";

test("JPEG push, polling, resize, and tab switch", async t => {
  const {session:s,url} = await fixture(t);
  const next = () => once(s,"frame",{signal:AbortSignal.timeout(5000)}).then(([frame]) => frame);
  const keepStreaming = () => {};
  s.on("frame", keepStreaming);
  const first = await next();
  assert.ok(Buffer.from(first.jpeg,"base64").subarray(0,2).equals(Buffer.from([255,216])));
  const {frame} = await s.view();
  assert.ok(frame.sequence>=first.sequence);
  assert.equal((await s.view(Number.MAX_SAFE_INTEGER)).frame,null);
  await s.resize("iphone-se");
  await s.newTab(url+"/other");
  const fresh = next();
  await s.evaluate(() => { document.body.style.background = "purple"; });
  const later = await fresh;
  s.off("frame", keepStreaming);
  assert.ok(later.sequence>frame.sequence);
});
test("human input, read-only snapshots, pause and explicit resume", async t => {
  const {session:s,url} = await fixture(t);
  const box = await s.page.locator("#name").boundingBox();
  const xy = {x:box.x+3,y:box.y+3};
  await s.take("viewer");
  await assert.rejects(s.agent(() => 1),{code:"CONTROL_INTERRUPTED"});
  await assert.rejects(s.click("#button",{resume:true}),{reason:"humanControl"});
  assert.ok((await s.snapshot()).elements.length);
  const send = e => s.input("viewer",e);
  for (const event of [{type:"mousemove",...xy},{type:"click",...xy},{type:"keydown",key:"Shift"},{type:"keyup",key:"Shift"},
    {type:"text",text:"abc"},{type:"key",key:"Backspace"},{type:"paste",text:"粘贴"},{type:"wheel",...xy,dx:0,dy:30}]) await send(event);
  assert.equal(await s.page.locator("#name").inputValue(),"ab粘贴");
  await send({type:"navigate",url:url+"/human"});
  assert.equal(s.page.url(),url+"/human");
  await s.release("viewer");
  await assert.rejects(s.click("#button"),{code:"SESSION_PAUSED"});
  await s.resume();
  await s.click("#button");
  await s.handoff();
  await s.click("#button",{resume:true});
});
test("viewer expiry and shutdown with a pending dialog", async t => {
  const {session:s,browser} = await fixture(t,{viewerTimeoutMs:100});
  await s.take("viewer");
  await once(s,"state",{signal:AbortSignal.timeout(2000)});
  assert.equal(s.control.controller,null);
  assert.equal((await s.status()).paused,true);
  await assert.rejects(s.click("#alert",{resume:true}),{code:"DIALOG_PENDING"});
  await s.close();
  assert.equal(browser.list().length,0);
});

test("viewer dialog response, history and URL restrictions", async t => {
  const {session:s,url} = await fixture(t);
  await s.take("human");
  const input = event => s.input("human",event);
  await input({type:"navigate",url:url+"/next"});
  await input({type:"back"});
  assert.equal(s.page.url(),url+"/");
  await input({type:"forward"});
  await input({type:"reload"});
  assert.equal(s.page.url(),url+"/next");
  await assert.rejects(input({type:"navigate",url:"https://invalid.test"}),{code:"POLICY_VIOLATION"});
  const box = await s.page.locator("#confirm").boundingBox();
  await assert.rejects(input({type:"click",x:box.x+3,y:box.y+3}),{code:"DIALOG_PENDING"});
  await input({type:"dialog",accept:false});
  assert.equal(await s.page.evaluate(() => window.answer),false);
  await assert.rejects(input({type:"dialog"}),{code:"NO_PENDING_DIALOG"});
});
