import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { parseCliArgs } from "../src/cli.mjs";
import { PreviewClient } from "../src/client.mjs";
import { fixtureSite } from "./fixture.mjs";

const bin = fileURLToPath(new URL("../bin/preview-sdk-server.mjs", import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.startsWith("PREVIEW_") && !["HOST", "PORT"].includes(key)));

test("flags override environment, which overrides generic host and port", () => {
  const config = parseCliArgs(["--port", "0", "--allowed-origins", "https://one.test, https://two.test"], {
    PREVIEW_TOKEN: "secret", PREVIEW_HOST: "localhost", HOST: "host", PREVIEW_PORT: "8123",
    PORT: "8124", PREVIEW_ALLOWED_ORIGINS: "https://three.test",
  });
  assert.equal(config.host, "localhost");
  assert.equal(config.port, 0);
  assert.deepEqual(config.browserOptions.allowedOrigins, ["https://one.test", "https://two.test"]);
  assert.equal(parseCliArgs([], { PREVIEW_ALLOW_UNAUTHENTICATED: "1" }).port, 8003);
});

test("invalid numbers and isolation fail early", () => {
  for (const port of ["x", "-1", "1.5", "65536", ""])
    assert.throws(() => parseCliArgs(["--allow-unauthenticated", "--port", port]), /--port/);
  assert.throws(() => parseCliArgs(["--allow-unauthenticated", "--isolation", "other"]), /--isolation/);
});

test("help and version work without configuration", () => {
  for (const [name, short, pattern] of [["help", "-h", /PREVIEW_PROFILE_ROOT/], ["version", "-v", /^0\.2\.0\s*$/]]) {
    assert.deepEqual(parseCliArgs([short]), { [name]: true });
    const result = spawnSync(process.execPath, [bin, "--" + name], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, pattern);
  }
});

test("standalone server requires a token by default", () => {
  const result = spawnSync(process.execPath, [bin], { env, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PREVIEW_TOKEN/);
  assert.equal(result.stdout, "");
});

test("standalone CLI serves real browser sessions and exits on SIGTERM", { timeout: 30000 }, async t => {
  const { url, dir, executablePath } = await fixtureSite(t);
  const token = "cli-e2e-secret";
  const profileRoot = join(dir, "profiles");
  const child = spawn(process.execPath, [bin, "--port", "0", "--profile-root", profileRoot,
    "--allowed-origins", url, ...(executablePath ? ["--chromium", executablePath] : [])], {
    env: { ...env, PREVIEW_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  t.after(async () => { child.kill("SIGKILL"); await closed; });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  const ready = await Promise.race([
    once(lines, "line").then(([line]) => JSON.parse(line)),
    closed.then(() => { throw new Error("Server exited before startup: " + stderr); }),
  ]);
  assert.equal(ready.profileRoot, profileRoot);
  assert.equal(ready.isolation, "profile");
  assert.deepEqual(await (await fetch(ready.url + "/health")).json(), { ok: true });
  const client = new PreviewClient({ baseUrl: ready.url, token });
  const session = await client.open("cli");
  await session.navigate(url);
  assert.equal(await session.evaluate("document.title"), "Local fixture");
  await session.close();
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal((stdout + stderr).includes(token), false);
});
