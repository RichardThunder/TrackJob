import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fixture } from "./fixture.mjs";

test("navigation, stable element identity, snapshot generations and diagnostics", async t => {
  const {session:s,url} = await fixture(t);
  await s.navigate(url+"/two");
  await s.goBack();
  assert.equal(s.page.url(),url+"/");
  await s.goForward();
  await s.reload();
  const snapshot = () => s.snapshot({maxTextLength:100,includeImage:true});
  const ref = snap => "aria-ref="+snap.elements.find(e => e.name==="Run").ref;
  const first = await snapshot();
  assert.ok(first.image && first.imageMimeType==="image/png" && first.ariaSnapshot.length<=100);
  await s.click(ref(first));
  assert.equal(await s.evaluate("button.dataset.clicked"),"yes");
  const second = await snapshot();
  await assert.rejects(s.click(ref(first)),{code:"STALE_REF"});
  await s.evaluate(() => document.querySelector("#button").replaceWith(document.querySelector("#button").cloneNode(true)));
  await assert.rejects(s.click(ref(second)),{code:"STALE_REF"});
  const third = await snapshot();
  await s.reload();
  await assert.rejects(s.click(ref(third)),{code:"STALE_REF"});
  const fourth = await snapshot();
  await s.handoff();
  await assert.rejects(s.click(ref(fourth),{resume:true}),{code:"STALE_REF"});
  await s.evaluate(async () => {
    console.warn("fixture warning");
    setTimeout(() => {throw Error("uncaught fixture")},0);
    await fetch("/missing");
    await fetch("/fail").catch(() => {});
  });
  const {diagnostics} = await snapshot();
  assert.ok(diagnostics.console.some(e => e.text==="fixture warning"));
  assert.ok(diagnostics.pageErrors.some(e => e.message.includes("uncaught fixture")));
  assert.ok(diagnostics.networkErrors.some(e => e.status===404));
  assert.ok(diagnostics.networkErrors.some(e => e.failureText && e.url.endsWith("/fail")));
  await assert.rejects(s.navigate("https://other.test"),{code:"POLICY_VIOLATION"});
});

test("actions, uploads, wait conditions, evaluation and appearance", async t => {
  const {session:s,file,url} = await fixture(t);
  await s.click("#button",{button:"right"});
  await s.click("#button",{clickCount:2});
  assert.deepEqual(await s.evaluate(() => ({...button.dataset})),{right:"yes",clicked:"yes",double:"yes"});
  await s.fill("#name","old");
  await s.type("#name","new",{clear:true,delayMs:5});
  assert.equal(await s.evaluate("document.querySelector('#name').value"),"new");
  await s.press("a",{selector:"#name",modifiers:[process.platform === "darwin" ? "Meta" : "Control"]});
  assert.equal(await s.evaluate("document.querySelector('#name').selectionEnd"),3);
  await s.hover("#button");
  assert.ok(await s.evaluate("button.matches(':hover')"));
  for (const [choice,value] of [["Beta","b"],["a","a"]]) {
    await s.select("#choice",choice);
    assert.equal(await s.evaluate("choice.value"),value);
  }
  await s.drag("#source","#dest");
  await s.waitFor({text:"dropped",selector:"#dest",urlIncludes:url});
  await s.scroll(0,120,{x:10,y:100});
  await s.page.waitForFunction(() => scrollY>0);
  await s.upload([file],{selector:"#file"});
  assert.equal(await s.evaluate("file.files[0].name"),"sample.txt");
  await s.click("#choose");
  assert.deepEqual((await s.status()).pendingFileChooser,{multiple:false});
  await s.upload([]);
  assert.equal(await s.evaluate("file.files.length"),0);
  await s.click("#choose");
  await s.upload([file]);
  assert.equal(await s.evaluate("file.files[0].name"),"sample.txt");
  await assert.rejects(s.upload([process.execPath],{selector:"#file"}),{code:"POLICY_VIOLATION"});
  assert.equal(await s.evaluate(x => x+1,{arg:2}),3);
  assert.equal(await s.evaluate("Promise.resolve(42)"),42);
  await assert.rejects(s.evaluate("'x'.repeat(100)",{maxResultBytes:20}),{code:"ACTION_FAILED"});
  await s.resize("iphone-se");
  assert.equal(await s.evaluate("innerWidth"),375);
  await s.resize({width:800,height:600});
  await s.setAppearance("dark");
  assert.ok(await s.evaluate("matchMedia('(prefers-color-scheme: dark)').matches"));
  const png = await s.screenshot();
  assert.equal(png.toString("ascii",1,4),"PNG");
});

test("dialogs, popups, active page, session registry and external close", async t => {
  const {browser,session:s,url} = await fixture(t);
  for (const type of ["alert","confirm","prompt"]) {
    const pending = once(s,"dialog");
    await assert.rejects(s.click("#"+type),{code:"DIALOG_PENDING"});
    assert.equal((await pending)[0].type,type);
    await s.handleDialog({accept:type!=="confirm",promptText:type==="prompt"?"reply":undefined});
    if (type!=="alert") assert.equal(await s.evaluate("answer"),type==="confirm"?false:"reply");
  }
  const original = s.activeTabId;
  const snap = await s.snapshot();
  const newId = await s.newTab(url+"/new");
  assert.equal(s.activeTabId,newId);
  await s.selectTab(original);
  await assert.rejects(s.click("aria-ref="+snap.elements[0].ref),{code:"STALE_REF"});
  const popup = s.page.waitForEvent("popup");
  await s.click("#popup");
  await popup;
  assert.equal(s.tabs().length,3);
  await s.selectTab(s.tabs().at(-1).tabId);
  assert.equal(s.page.url(),url+"/popup");
  await s.closeTab(s.activeTabId);
  await s.closeTab(newId);
  assert.equal(s.activeTabId,original);
  const [a,b] = await Promise.all([browser.open("second"),browser.open("second")]);
  assert.equal(a,b);
  assert.equal(browser.getByKey("second"),b);
  await a.context.close();
  assert.equal(browser.get(a.id),undefined);
  assert.equal(browser.list().length,1);
});

test("timeout reports promptly, drains unfinished work, and close releases a stuck callback", async t => {
  const {session:s} = await fixture(t);
  const gate = Promise.withResolvers();
  await assert.rejects(s.agent(() => gate.promise,{timeoutMs:30}),{name:"TimeoutError"});
  let taken = false;
  const take = s.take("viewer").then(() => {taken = true;});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(taken,false);
  gate.resolve();
  await take;
  await s.release("viewer");
  await assert.rejects(s.agent(() => new Promise(() => {}),{timeoutMs:30,resume:true}),{name:"TimeoutError"});
  await s.close();
});
