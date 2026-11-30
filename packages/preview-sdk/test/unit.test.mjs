import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as sdk from "../src/index.mjs";
import { uploadPaths, checkUrl } from "../src/actions.mjs";

test("structured errors and preset bounds", () => {
  for (const [name, code] of Object.entries({ BrowserSessionPausedError:"SESSION_PAUSED", BrowserSessionNotFoundError:"SESSION_NOT_FOUND",
    BrowserActionError:"ACTION_FAILED", BrowserPolicyError:"POLICY_VIOLATION", BrowserInvalidInputError:"INVALID_INPUT", BrowserControlInterrupted:"CONTROL_INTERRUPTED" })) {
    const error = new sdk[name]();
    assert.ok(error instanceof sdk.PreviewSdkError);
    assert.equal(error.name, name);
    assert.equal(error.code, code);
  }
  assert.deepEqual(sdk.resolveViewport({ preset:"iphone-se", orientation:"landscape" }), {width:667,height:375});
  for (const size of [{width:0},{height:99999},{preset:"toString"},{orientation:"flat"}]) assert.throws(() => sdk.resolveViewport(size), {code:"INVALID_INPUT"});
});
test("URL callbacks and origins both apply", async () => {
  const options = {allowedOrigins:["https://example.test"], urlPolicy:async url => !url.endsWith("/private")};
  assert.equal(await checkUrl("https://example.test",options),"https://example.test/");
  for (const url of ["https://other.test", "https://example.test/private"]) await assert.rejects(checkUrl(url,options), {code:"POLICY_VIOLATION"});
});
test("realpath rejects traversal, missing files, directories and symlink escape", async t => {
  const dir = await mkdtemp(join(tmpdir(),"preview-policy-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,"root");
  await mkdir(root);
  await writeFile(join(dir,"secret"),"");
  await symlink(join(dir,"secret"),join(root,"link"));
  for (const file of ["../secret","link","missing","."]) await assert.rejects(uploadPaths([root+"/"+file],root),{code:"POLICY_VIOLATION"});
});
test("ownership invalidates queued work and adjacent human events coalesce", async () => {
  const c = new sdk.SessionControl("runner");
  const gate = Promise.withResolvers();
  const running = c.agent("runner", () => gate.promise);
  await Promise.resolve();
  const interrupted = assert.rejects(c.agent("runner", () => assert.fail()),sdk.BrowserControlInterrupted);
  const takeover = c.take("viewer");
  assert.equal(c.observe(() => c.controller),"viewer");
  gate.resolve();
  await Promise.all([running,interrupted,takeover]);
  const seen = [];
  const move = n => c.humanLatest("viewer","move",n,value => seen.push(value));
  await Promise.all([move(1),move(2),c.human("viewer",() => seen.push("click")),move(3)]);
  assert.deepEqual(seen,[2,"click",3]);
  await c.release("viewer");
  await c.close();
});
