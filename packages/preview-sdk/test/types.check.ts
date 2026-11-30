// Compile-only consumer. Import all four public entry points through NodeNext exports.
import {
  PreviewBrowser,
  PreviewSession,
  SessionControl,
  VIEWPORT_PRESETS,
  resolveViewport,
  BrowserActionError,
  BrowserControlInterrupted,
  BrowserInvalidInputError,
  BrowserPolicyError,
  BrowserSessionNotFoundError,
  BrowserSessionPausedError,
  PreviewSdkError,
  type BrowserAction,
  type ViewerInputEvent,
  type SessionEvents,
} from "trackjob-preview-sdk";
import {
  startPreviewServer,
  createPreviewHttpHandler,
} from "trackjob-preview-sdk/server";
import {
  PreviewClient,
  remoteError,
  BrowserActionError as RemoteActionError,
} from "trackjob-preview-sdk/client";

import {
  createPreviewMcpServer,
  MCP_PROTOCOL_VERSIONS,
  MCP_TOOL_DEFINITIONS,
  type McpToolName,
  type PreviewMcpServer,
} from "trackjob-preview-sdk/mcp";

async function consumer(url: string) {
  const browser = new PreviewBrowser({
    profileRoot: "./profiles",
    launchOptions: { headless: true },
    viewport: resolveViewport({
      preset: "ipad-mini",
      orientation: "landscape",
    }),
    screencastOptions: { quality: 80 },
    allowedOrigins: [url],
    urlPolicy: async (href) => href.startsWith(url),
  });
  browser.once("session:open", (session) => session.tabs());
  browser.on("session:close", (session) => session.id);
  const s: PreviewSession = await browser.open("demo", {
    viewport: VIEWPORT_PRESETS.desktop,
  });
  // @ts-expect-error The active tab exposes its control through a getter.
  s.control = s.control;
  // @ts-expect-error Resizing must also update the underlying page.
  s.viewport = { width: 800, height: 600 };
  // @ts-expect-error Appearance must also update the underlying page.
  s.colorScheme = "dark";
  const ctrl: SessionControl = s.control;
  ctrl.observe(() => ctrl.generation);
  await ctrl.agent("runner", async () => ctrl.controller);
  await s.navigate(url, { waitUntil: "none" });
  const snap = await s.snapshot({ includeImage: true });
  const target = "aria-ref=" + snap.elements[0].ref;
  const actions: BrowserAction[] = [
    { type: "click", target, modifiers: ["Shift"] },
    { type: "type", text: "hi", clear: true },
    { type: "fill", selector: "input", value: "hello" },
    { type: "hover", x: 12, y: 10 },
    { type: "select", locator: "select", values: ["a"] },
    { type: "drag", source: target, target: { x: 2, y: 3 } },
    { type: "press", key: "Enter" },
    { type: "scroll", deltaX: 0, deltaY: 10 },
    { type: "upload", paths: [] },
  ];
  for (const action of actions) {
    if (action.type === "select") (await s.act(action)).join(",");
    else await s.act(action, { timeoutMs: 1500 });
  }
  await s.click(target);
  await s.type(target, "text");
  await s.fill(target, "");
  await s.hover(target);
  await s.select(target, "alpha");
  await s.drag(target, target);
  await s.press("Tab");
  await s.scroll(0, 100);
  await s.upload([], { locator: "input" });
  await s.waitFor({ urlIncludes: url });
  await s.screenshot({ type: "jpeg", quality: 85 });
  await s.agent((page) => page.title());
  (await s.evaluate((n: number) => n + 1, { arg: 1 })).toFixed();
  await s.resize("pixel-7");
  await s.setAppearance("dark");
  await s.selectTab(await s.newTab(url));
  await s.closeTab(s.tabs()[0].tabId);
  await s.handleDialog({ accept: true });
  await s.handoff();
  await s.take("viewer");
  const inputs: ViewerInputEvent[] = [
    { type: "click", x: 1, y: 1 },
    { type: "dblclick", x: 1, y: 1 },
    { type: "mousedown", x: 3, y: 3 },
    { type: "mousemove", x: 1, y: 1 },
    { type: "mouseup", x: 1, y: 1 },
    { type: "wheel", x: 1, y: 1, dx: 0, dy: 4 },
    { type: "key", key: "Enter" },
    { type: "keydown", key: "Alt" },
    { type: "keyup", key: "Alt" },
    { type: "text", text: "a" },
    { type: "paste", text: "b" },
    { type: "navigate", url },
    { type: "back" },
    { type: "forward" },
    { type: "reload" },
    { type: "upload", paths: [] },
    { type: "dialog", accept: false },
  ];
  for (const input of inputs) await s.input("viewer", input);
  const listener = (frame: SessionEvents["frame"][0]) => frame.jpeg.length;
  s.on("frame", listener)
    .off("frame", listener)
    .once("state", (state) => state.paused);
  s.on("console", (e) => e.text)
    .on("dialog", (e) => e.defaultValue)
    .on("filechooser", (e) => e.multiple)
    .on("tabs", (tabs) => tabs[0].url)
    .on("navigation", (e) => e.tabId)
    .once("close", () => {});
  await s.view(0, "viewer");
  await s.release("viewer");
  await s.resume();
  await s.goBack();
  await s.goForward();
  await s.reload({ waitUntil: "load" });
  // @ts-expect-error History traversal always waits for a Playwright navigation state.
  await s.goBack({ waitUntil: "none" });
  // @ts-expect-error A fill action must identify an element.
  await s.act({ type: "fill", x: 1, y: 2, value: "hello" });
  const token = "example";
  createPreviewHttpHandler(browser, { token });
  const server = await startPreviewServer({ browser, token });
  const client = new PreviewClient({ baseUrl: server.url, token });
  await client.health();
  await client.list();
  const remote = await client.open("demo");
  await client.get(remote.id);
  await client.session(remote.id).status();
  // @ts-expect-error Remote evaluation only accepts source text.
  await remote.evaluate(() => 1);
  // @ts-expect-error Remote screenshots cannot write a host file.
  await remote.screenshot({ savePath: "/tmp/screen.png" });
  await remote.navigate(url);
  await remote.act({ type: "click", target });
  await remote.take("human");
  await remote.input("human", { type: "reload" });
  await remote.release("human");
  await remote.resume();
  (await remote.screenshot()).toString("base64");
  for await (const e of remote.subscribe({ frames: true })) {
    if (e.event === "frame") e.data.jpeg.toUpperCase();
    if (e.event === "status") e.data.tabs.map((tab) => tab.url);
  }
  await remote.close();
  await server.close({ closeBrowser: true });
  const errors: Error[] = [
    new PreviewSdkError("failure", "CUSTOM"),
    new BrowserControlInterrupted(),
    new BrowserSessionPausedError(),
    new BrowserSessionNotFoundError("missing"),
    new BrowserPolicyError("denied"),
    new BrowserActionError("failed"),
    new BrowserInvalidInputError("invalid"),
    new RemoteActionError("failed"),
    remoteError(),
  ];
  return errors;
}

async function workspaceConsumer(
  browser: PreviewBrowser,
  client: PreviewClient,
) {
  const workspace = await browser.openWorkspace("demo", {
    isolation: "profile",
  });
  const remote = await client.open("shared", {
    isolation: "context",
    restore: true,
  });
  await browser.listSavedWorkspaces();
  await client.listWorkspaces();
  await client.cloneWorkspace("demo", "clone");
  await client.deleteWorkspace("clone");
  for (const session of [workspace, remote]) {
    const group = await session.createTabGroup("account", { isolated: true });
    const tabId = await session.newTab(undefined, {
      groupId: group.groupId,
      activate: false,
    });
    await session.tab(tabId).take("viewer");
    await session.release("viewer", { tabId });
    await session.handoffGroup(group.groupId);
    await session.resumeGroup(group.groupId);
    await session.parallel([{ tabId, method: "evaluate", args: ["1+1"] }], {
      maxConcurrency: 1,
    });
    await session.setMetadata({ label: "demo" });
    await session.saveState();
  }
}

async function mcpConsumer(browser: PreviewBrowser, client: PreviewClient) {
  const server: PreviewMcpServer = createPreviewMcpServer({ browser });
  const remote = createPreviewMcpServer({ client });
  const protocolVersion = MCP_PROTOCOL_VERSIONS[0];
  const toolName: McpToolName = MCP_TOOL_DEFINITIONS[0].name;
  await server.handleMessage({
    jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion },
  });
  const response = await remote.handleMessage({
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName },
  });
  if (response && "result" in response && "content" in response.result) {
    for (const block of response.result.content)
      if (block.type === "image") block.data.toUpperCase();
  }
  const transport = server.connectStdio({ maxMessageBytes: 65536 });
  await transport.close();
  await transport.closed;
  await server.close({ closeBrowser: false });
  // @ts-expect-error A server accepts exactly one backend.
  createPreviewMcpServer({ browser, client });
  // @ts-expect-error The tool catalog exposes immutable schemas.
  server.tools[0].inputSchema.properties.sessionId.type = "boolean";
}
