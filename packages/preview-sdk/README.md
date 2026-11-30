# TrackJob Preview SDK

Embed a Chromium session that an automation runner and a human can operate in turn. Both see the same active tab, including unsubmitted form values. Each workspace key has its own checkpoint directory and uses a dedicated Chromium profile by default. Live sessions, viewer leases and snapshot references belong to the running process.

| Entry point | Use it for |
| --- | --- |
| `trackjob-preview-sdk` | Own the Playwright browser contexts, automate pages, observe events and coordinate access with `SessionControl`. |
| `trackjob-preview-sdk/server` | Expose that core through a Node HTTP handler or standalone HTTP/SSE server. |
| `trackjob-preview-sdk/client` | Call a running server with fetch and consume its event stream with an async iterator. |
| `trackjob-preview-sdk/mcp` | Expose Preview workspaces and browser controls to an MCP client. |

### Installation and Chromium

Use Node.js 22 or later. Choose one installation method in the consuming project:

```sh
npm install github:RichardThunder/preview-sdk
# From a release tarball built with npm ci && npm pack in the SDK checkout:
npm install /path/to/trackjob-preview-sdk-0.2.0.tgz
# From npm once version 0.2.0 is published:
npm install trackjob-preview-sdk@0.2.0
```

On the browser host, run `npx playwright install chromium`. For a headless-only installation use `npx playwright install --only-shell chromium`. To use an existing compatible browser, set `launchOptions: { executablePath: "/absolute/path/to/chromium" }` on the browser host.

All four entry points publish ESM and TypeScript declarations. For TypeScript use NodeNext module resolution and current Node ambient types in the consuming project. The remote client needs fetch and Buffer. Only the host launches Chromium.

### Standalone CLI

Set `PREVIEW_TOKEN` to a secret shared with your clients. In the consuming project run `npx preview-sdk-server`. From the SDK checkout run `npm ci`, install Chromium, then run `npm start`. The CLI prints one JSON line with the listening URL, isolation mode and absolute profile directory. SIGTERM and SIGINT close the HTTP listener and browser sessions.

Flags override environment variables. When two variables appear, the first takes precedence.

| Flag | Environment | Default or meaning |
| --- | --- | --- |
| `--host` | `PREVIEW_HOST`, `HOST` | `127.0.0.1` |
| `--port` | `PREVIEW_PORT`, `PORT` | 8003. Use 0 to choose an available port. |
| `--token` | `PREVIEW_TOKEN` | Required unless unauthenticated access is enabled. |
| `--allow-unauthenticated` | `PREVIEW_ALLOW_UNAUTHENTICATED` | Disabled. Set to 1 or true to enable. |
| `--profile-root` | `PREVIEW_PROFILE_ROOT` | `./profiles` |
| `--upload-root` | `PREVIEW_UPLOAD_ROOT` | Optional directory for permitted upload files. |
| `--base-path` | `PREVIEW_BASE_PATH` | Empty. Prefix for all routes, including health. |
| `--allowed-origins` | `PREVIEW_ALLOWED_ORIGINS` | Optional comma-separated navigation origins. |
| `--isolation` | `PREVIEW_ISOLATION` | `profile` or `context`. Defaults to `profile`. |
| `--chromium` | `PREVIEW_SDK_CHROMIUM`, `PREVIEW_CHROMIUM` | Playwright-managed executable by default. |
| `--cors-origin` | `PREVIEW_CORS_ORIGIN` | Optional origin for browser clients. |
| `--max-body-bytes` | `PREVIEW_MAX_BODY_BYTES` | 262144 bytes |
| `--sse-heartbeat-ms` | `PREVIEW_SSE_HEARTBEAT_MS` | 15000 ms |
| `--timeout-ms` | `PREVIEW_TIMEOUT_MS` | 20000 ms |
| `--viewer-timeout-ms` | `PREVIEW_VIEWER_TIMEOUT_MS` | 25000 ms |
| `--help`, `-h` | — | Print usage. |
| `--version`, `-v` | — | Print package version. |

### MCP server

`preview-sdk-mcp` serves MCP over stdio. Install Chromium for local mode. Remote mode connects to a running Preview HTTP server and uses that host's browser, workspace storage, and policies.

```sh
npx preview-sdk-mcp --profile-root ./profiles --allowed-origins https://example.com
# With PREVIEW_TOKEN set in the environment
npx preview-sdk-mcp --server-url http://127.0.0.1:8003
```

Flags override environment variables. Local mode also accepts `--upload-root`, `--isolation`, `--chromium`, `--viewport`, `--timeout-ms`, and `--viewer-timeout-ms`. In remote mode, `PREVIEW_URL` can select the host, `PREVIEW_TOKEN` supplies its bearer token, and `--request-timeout-ms` or `PREVIEW_REQUEST_TIMEOUT_MS` controls request timeouts. Run `preview-sdk-mcp --help` for the complete flag and environment list.

This client configuration assumes the package is installed in the project.

```json
{
  "mcpServers": {
    "preview": {
      "command": "/absolute/path/to/node_modules/.bin/preview-sdk-mcp",
      "args": ["--profile-root", "/absolute/path/to/profiles"],
      "env": {
        "PREVIEW_ALLOWED_ORIGINS": "https://example.com",
        "PREVIEW_UPLOAD_ROOT": "/absolute/path/to/uploads"
      }
    }
  }
}
```

For a remote configuration, use `["--server-url", "http://127.0.0.1:8003"]` as the arguments and provide `PREVIEW_TOKEN` through the client's environment or secret store.

```js
import { createPreviewMcpServer } from "trackjob-preview-sdk/mcp";

const mcp = createPreviewMcpServer({
  browserOptions: { profileRoot: "./profiles", allowedOrigins: ["https://example.com"] },
});
try {
  await mcp.connectStdio().closed;
} finally {
  await mcp.close();
}
```

Supply exactly one of `browserOptions`, an existing `browser`, `clientOptions`, or an existing `client`. Use `handleMessage(message)` to dispatch a parsed JSON-RPC message without stdio. Closing the adapter closes a browser it created from `browserOptions`. For an injected browser, pass `close({ closeBrowser: true })` to close it explicitly. Remote HTTP servers and their sessions remain available after the adapter disconnects.

| Tools | Operations |
| --- | --- |
| `preview_workspace_list`, `preview_workspace_clone`, `preview_workspace_delete`, `preview_session_open`, `preview_session_close`, `preview_state` | Find, open, close, clone, delete, or save a workspace and update its metadata. |
| `preview_status`, `preview_snapshot`, `preview_screenshot`, `preview_wait_for` | Inspect page state and element references, capture images, or wait for a page condition. Images are MCP image blocks. |
| `preview_navigate`, `preview_history`, `preview_act`, `preview_evaluate`, `preview_dialog` | Navigate, interact with elements, run page JavaScript, or handle browser dialogs. |
| `preview_tabs`, `preview_tab_groups`, `preview_parallel`, `preview_viewport`, `preview_handoff` | Manage tabs and isolated groups, run batch operations, change appearance, or transfer control to a human. |

Use `preview://workspaces` and `preview://sessions` to discover saved workspaces and live sessions. Read `preview://sessions/{sessionId}/status` with a URL-encoded session ID for current status. Tools accept a live session ID or workspace key. Omitting it uses the last workspace opened or cloned through MCP, or the sole live session if one exists. Tab-scoped tools accept `tabId` to operate on a background tab.

### Standalone Docker server

From the SDK checkout with `PREVIEW_TOKEN` exported, build and start a server with persistent profiles and a loopback port:

```sh
docker build -t preview-sdk:0.2.0 .
docker run --rm --init --shm-size=512m -p 127.0.0.1:8003:8003 \
  -e PREVIEW_TOKEN -v preview-profiles:/data/profiles preview-sdk:0.2.0
```

Alternatively, run `docker compose up --build -d` from the same directory. Compose publishes port 8003 on the host by default. Set `PREVIEW_PORT` to change the published port. The image runs as the node user and restricts uploads to `/data/uploads`. To provide files, enable the read-only upload mount in the Compose file.

Check the public health endpoint and open an authenticated session from a project with the SDK installed:

```sh
curl -fsS "http://127.0.0.1:${PREVIEW_PORT:-8003}/health"
node --input-type=module <<'JS'
import { PreviewClient } from "trackjob-preview-sdk/client";
const client = new PreviewClient({
  baseUrl: "http://127.0.0.1:" + (process.env.PREVIEW_PORT || 8003),
  token: process.env.PREVIEW_TOKEN,
});
const session = await client.open("docker-demo");
try {
  console.log(await session.evaluate("document.title"));
} finally {
  await session.close();
}
JS
```

### Quick start · in process

This snippet expects your application at `APP_URL` with a labeled textbox. The runnable example below serves its own draft editor.

```js
import { PreviewBrowser } from "trackjob-preview-sdk";

const url = process.env.APP_URL;
const browser = new PreviewBrowser({
  profileRoot: "./profiles",
  allowedOrigins: [new URL(url).origin],
});
try {
  const s = await browser.open("draft-editor");
  await s.navigate(url);
  const { elements } = await s.snapshot();
  const field = elements.find(el => el.role === "textbox");
  if (!field) throw new Error("Expected a textbox");
  await s.type("aria-ref=" + field.ref, "Draft");
  await s.take("editor");
  await s.input("editor", { type: "text", text: " reviewed" });
  await s.release("editor");
  await s.resume();
  console.log(await s.evaluate(() => document.activeElement.value));
} finally {
  await browser.close();
}
```

### Quick start · HTTP and SSE

The server defaults to loopback and chooses an available port. Supply a secret through the environment. In a separate client process, use the printed URL (including any base path) and the same secret.

```js
import { startPreviewServer } from "trackjob-preview-sdk/server";

const host = await startPreviewServer({
  token: process.env.PREVIEW_TOKEN,
  browserOptions: { profileRoot: "./profiles", allowedOrigins: [new URL(process.env.APP_URL).origin] },
});
console.log(host.url);
process.once("SIGINT", () => void host.close());
```

```js
import { PreviewClient } from "trackjob-preview-sdk/client";

const client = new PreviewClient({ baseUrl: process.env.PREVIEW_URL, token: process.env.PREVIEW_TOKEN });
const session = await client.open("draft-editor");
const stream = session.subscribe({ frames: true, viewer: "editor", signal: AbortSignal.timeout(15000) });
try {
  console.log((await stream.next()).value); // Initial status, stream connected.
  await session.navigate(process.env.APP_URL);
  await session.take("editor");
  await session.release("editor");
  await session.resume();
  let frameSeen = false, stateSeen = false;
  for await (const { event, data } of stream) {
    if (event === "frame") frameSeen = Boolean(data.jpeg);
    if (event === "state") { console.log(data.owner, data.paused); stateSeen = true; }
    if (frameSeen && stateSeen) break;
  }
} finally {
  await stream.return();
  await session.close();
}
```

### Workspaces, groups and checkpoints

Choose `isolation: "profile"` for a dedicated persistent Chromium profile or `"context"` for a workspace in a shared Chromium process. Set the default on `PreviewBrowser` or choose it per `openWorkspace(key, options)`. Each workspace starts with a default group. Named groups share its primary login unless you request an isolated group.

```js
const ws = await browser.openWorkspace("customers", { isolation: "context" });
const primary = ws.activeTabId;
const group = await ws.createTabGroup("Second account", { isolated: true });
const second = await ws.newTab(url, { groupId: group.groupId });
await ws.parallel([primary, second].map(tabId => ({
  tabId, method: "navigate", args: [url],
})), { maxConcurrency: 2 });
await ws.take("reviewer", { tabId: primary });
await ws.tab(second).fill("#name", "Second account draft");
await ws.setMetadata({ project: "customers" });
await ws.saveState();
```

Automation and viewer calls accept a final options argument with `tabId`. The tab handle targets the same queue without selecting the page. Each tab has independent ownership, lease, events, references, diagnostics and screencast. Untargeted calls and `session.control` follow the active tab. Batches return results in input order, use four workers by default and return null for navigation. Supported operations are navigate, reload, act, click, fill, press, evaluate, waitFor and snapshot. Use string expressions for HTTP evaluation.

`newTab(url, { groupId, activate: false })` creates a background tab. By default a new tab becomes active unless a viewer owns the active tab. The returned ID is immediately usable for targeted automation. The HTTP equivalent is `POST /sessions/:id/tabs` with the same options and a `url` field.

`handoffGroup(groupId)` pauses automation on current group members. `resumeGroup(groupId)` resumes them after any viewers have released control. Both methods operate on the group's tabs concurrently.

`listTabGroups()` returns group membership. `closeTabGroup(id)` closes the group's tabs and storage context. `listWorkspaces()` lists live sessions and `getWorkspace(idOrKey)` retrieves one. `deleteWorkspace(key)` closes the workspace and removes its files. `cloneWorkspace(sourceKey, targetKey)` opens an independent context-mode workspace from the source checkpoint, including when the source uses a native profile. The target key must be new.

Checkpoints live under `profileRoot/sha256(key)/checkpoint.json`. Structural edits schedule a save, explicit saves flush immediately, and closing a workspace flushes before closing Chromium. Each manifest references private storage files containing cookies, local storage and IndexedDB. Reopening restores tab IDs, group membership, active tab, viewport, color scheme, metadata, and per-tab session storage across origins, basic form values and scroll position. On the first restored visit to each saved origin, a preload seeds storage before page scripts run. Restored form controls dispatch bubbling `input` and `change` events. Restoration navigates to saved URLs. Password and file inputs are excluded. Pass `restore: false` to skip the checkpoint on open. Native profile data persists independently. Use one SDK host per profile root.

`await browser.listSavedWorkspaces()` discovers saved checkpoints and live sessions. Each entry has a key, isolation mode, active flag, optional metadata and a session ID while open.

| HTTP route | PreviewClient or remote session method | Response |
| --- | --- | --- |
| GET /workspaces | client.listWorkspaces() | 200, `{ workspaces }` |
| POST /workspaces/clone | client.cloneWorkspace(sourceKey, targetKey) | 201, `{ session }`; client returns a remote session |
| DELETE /workspaces/:key | client.deleteWorkspace(key) | 200, `{ ok: true }` |
| POST /sessions/:id/groups/:groupId/handoff | session.handoffGroup(groupId) | 200, `{ ok: true }` |
| POST /sessions/:id/groups/:groupId/resume | session.resumeGroup(groupId) | 200, `{ ok: true }` |

The clone body takes `sourceKey` and `targetKey`. URL-encode workspace keys used in route paths.

Remote sessions expose the same group and batch APIs. Under `/sessions/:id`, use GET or POST `groups`, DELETE `groups/:groupId`, or POST `metadata`, `save-state` and `parallel`. Command bodies accept `tabId`, and status and SSE requests accept a `tabId` query parameter. Use `session.tab(id).subscribe({frames:true})` for a single tab's stream.

### Browser and automation API

Construct `PreviewBrowser({ profileRoot, ...options })`. `open(key, overrides?)` creates or reuses a live session for the key, including concurrent opens. Launch settings apply when creating a session. `get(id)` and `getByKey(key)` return a session or undefined, and `list()` returns live session objects. `close(id)` closes one session. `close()` drains opens, closes all sessions and prevents further opens.

| Option | Meaning |
| --- | --- |
| profileRoot | Required directory for per-key persistent profiles. |
| launchOptions | Used for Chromium launch. Context-mode workspaces share the engine launched on the first open. |
| viewport | Preset name, dimensions, or an object combining preset, dimensions and orientation. |
| timeoutMs | Default operation budget, 20,000 ms. Zero disables the deadline. |
| viewerTimeoutMs | Lease duration, 25,000 ms by default. Valid range 1–2,147,483,647 ms. |
| allowedOrigins, urlPolicy | Origin allowlist and optional sync/async predicate receiving an absolute URL string. |
| uploadRoot | Directory containing files available for SDK uploads. |
| screencastOptions | JPEG quality (default 65), everyNthFrame (1), idleTimeoutMs after polling (5,000). |

Use the active tab through the following `PreviewSession` methods. Queued automation accepts `{ resume, timeoutMs }` where indicated in the declarations. A deadline can expire while waiting in the queue.

| Method | Behavior |
| --- | --- |
| navigate(url, opts), newTab(url?, opts) | Default waitUntil is domcontentloaded. Also supports load, networkidle, commit and none. With none, return before navigation settles and track outstanding work. navigate returns a Playwright response or null. newTab selects and returns a tab ID. |
| goBack(opts), goForward(opts), reload(opts) | Return a response or null. Support the four Playwright wait states. |
| status(), snapshot(opts?) | Read current state during automation or human control. Snapshot includes visible interactive elements, bounding boxes, page text, accessibility text and recent console/page/network errors. maxElements defaults to 200, maxTextLength to 20,000. includeImage adds base64 PNG or JPEG. A pending dialog yields a metadata-only snapshot. |
| act(action, opts?) | Dispatch a discriminated action. select returns selected values. The other eight actions resolve without a value. |
| click(target, opts), hover(target, opts), drag(source, target, opts) | Use selector strings, locator/selector objects or viewport coordinates. Click accepts button, clickCount, delayMs and modifiers. Drag accepts steps. |
| type(target, text, opts), fill(target, value, opts), select(target, values, opts) | Type can clear first or delay between keys. Fill and select require element targets. Select accepts a single value or a list and can match option labels. |
| press(key, opts), scroll(deltaX, deltaY, opts), upload(paths, opts) | Press supports modifiers and element focus. Scroll can move to a target first. Upload answers a pending chooser or sets files on the given input element. Paths refer to the host filesystem. |
| waitFor(conditions, opts?) | Wait for a locator/selector state, visible text, a URL substring, or a combination. States are visible, hidden, attached and detached. |
| evaluate(expression, opts?) | Execute a JavaScript string or serialized function in the page. Pass a function argument with arg. Results must be JSON-serializable or undefined. maxResultBytes defaults to 65,536. With awaitPromise false a returned promise yields undefined. |
| screenshot(opts?) | Return a Buffer. Choose PNG or JPEG, fullPage, JPEG quality 0–100, and optional local savePath. |
| resize(size, opts?), setAppearance(scheme, opts?) | Resize returns dimensions. Choose desktop, iphone-se, iphone-14-pro-max, pixel-7, ipad-mini or ipad-pro. resolveViewport also accepts width/height (1–16,384) and portrait/landscape. Appearance accepts system, light or dark. |
| handleDialog(opts?) | Accept (default) or dismiss a pending dialog, optionally supplying promptText and tabId. An operation opening a modal may reject with DIALOG_PENDING. |
| tabs(), selectTab(id), closeTab(id) | Includes popups. Selecting returns the tab ID. Closing the final tab raises LAST_TAB. Use close() to end a session. |
| agent(callback, opts?) | Run trusted Playwright code with the active Page under the same control queue. Raw page and context are available to the in-process host. |

Use `"aria-ref=" + element.ref` from the latest snapshot. A new snapshot replaces old refs. Navigation, switching away from a tab, handoff, owner changes and DOM removal can also invalidate them. On STALE_REF, take a new snapshot and identify the intended control again.

### Human control and live views

`handoff()` pauses automation in preparation for a human. `take(viewer)` reserves control, drains earlier work and pauses automation. The owning viewer sends `input(viewer, event)`. `release(viewer)` or lease expiration frees ownership and leaves automation paused. After release, call `resume()` or pass `{ resume: true }` to an automation operation. A different viewer or runner cannot take over an occupied lease.

`SessionControl` serializes agent, human and system commands. Its generation changes with ownership so queued commands from an earlier generation can be interrupted. `observe(fn)` reads without joining the action queue. Adjacent waiting mouse moves can coalesce and wheel deltas can accumulate.

- Poll `view(afterSequence, viewer)` to get owner, paused, viewport and a frame or null. Keep the last sequence number. Each frame carries a base64 JPEG.
- Send click, dblclick, mousedown, mouseup, mousemove or wheel with viewport x/y. Wheel also takes dx/dy. Keyboard inputs include key, keydown, keyup, text and paste. Viewer commands also support navigate, reload, back, forward, upload and dialog.
- Polling, viewer input and a matching SSE viewer heartbeat renew an active lease. Configure the heartbeat interval below the lease duration.
- `PreviewSession.on/off/once` expose frame, state, dialog, filechooser, navigation, tabs, console and close. State carries owner, paused and activeTabId. Navigation, dialog, filechooser and console identify the tab. Tabs emits the current list. Local close has no argument. Frame listeners activate screencasting on demand.
- `PreviewBrowser.on/off/once` expose session:open and session:close with the session object.

### HTTP adapter and remote client

Mount `createPreviewHttpHandler(browser, options)` with Node's createServer, or use `startPreviewServer({ token, browserOptions, ...options })`. Pass an existing browser in place of browserOptions to share it. The result has server, browser, url and close. Shutdown closes a browser created by the server. Override with `close({ closeBrowser })` for an injected browser. Configure host, port, basePath, maxBodyBytes (default 256 KiB), sseHeartbeatMs (15,000) and corsOrigin as needed.

Paths below are relative to basePath. **S** stands for `/sessions/{encodedSessionId}`. Every session route, including SSE, requires the configured Bearer token. GET /health is public. With corsOrigin configured, OPTIONS preflight is public and returns 204. JSON commands take an object. An empty body is equivalent to an empty object.

| Method | Path | Payload / query | Success response |
| --- | --- | --- | --- |
| GET | /health | — | {ok:true} |
| GET | /sessions | — | {sessions:[status,…]} |
| POST | /sessions | key, viewport?, timeoutMs?, viewerTimeoutMs? | 201 {session:status} |
| GET | S or S/status | — | status |
| DELETE | S | — | {ok:true} |
| GET | S/events | frames=1 and/or viewer | SSE starting with status, then session events. close carries null. |
| POST | S/navigate, S/back, S/forward, S/reload | navigate takes url. All take navigation options. | {ok:true,url} |
| POST | S/snapshot | snapshot options | snapshot |
| POST | S/act | action fields, resume?, timeoutMs? | {ok:true,result?} |
| POST | S/wait-for | conditions, resume?, timeoutMs? | {ok:true} |
| POST | S/evaluate | expression string, evaluation options | {value?} |
| POST | S/screenshot | type?, fullPage?, quality?, resume?, timeoutMs? | {image,mimeType} |
| POST | S/resize, S/appearance | viewport fields or colorScheme, resume? | {viewport} or {colorScheme} |
| POST | S/dialog | accept?, promptText?, tabId?, control options | {ok:true} |
| GET | S/tabs | — | {tabs,activeTabId} |
| POST | S/tabs | url?, navigation options | 201 {tabId,tabs} |
| POST | S/tabs/{id}/select | control options | {tabId,tabs} |
| DELETE | S/tabs/{id} | control options | {ok:true,tabs,activeTabId} |
| POST | S/handoff, S/resume | {} | {ok:true} |
| POST | S/viewer/view | after?, viewer? | {frame,owner,paused,viewport} |
| POST | S/viewer/take, S/viewer/release | viewer | {ok:true,owner,paused} |
| POST | S/viewer/input | viewer, event | {ok:true} |

`PreviewClient({baseUrl, token, fetch?, timeoutMs?})` exposes health, open, list, get, session, close and raw request. session(id) constructs a handle immediately. get(id) fetches status first. The request timeout defaults to 30 seconds. Remote commands with an explicit positive operation budget allow at least that budget plus five seconds for transport. Zero disables the corresponding deadline. Streams accept an AbortSignal.

RemotePreviewSession methods unwrap action results, screenshot bytes, evaluated values and selected tab IDs. Navigation returns an object with ok and url, and tabs() is asynchronous. Use `subscribe({ frames, viewer, signal })` for SSE. Breaking the loop releases the stream. Slow subscribers may miss frames under backpressure.

### Errors

HTTP errors have the shape `{error:{code,message,reason?,details?}}`. The client maps them via remoteError. Inspect code for recovery and reason for control interruptions.

| HTTP | Code | Client error |
| --- | --- | --- |
| 400 | INVALID_INPUT | BrowserInvalidInputError |
| 400 | INVALID_JSON | PreviewSdkError |
| 401 / 403 | UNAUTHORIZED / POLICY_VIOLATION | PreviewSdkError / BrowserPolicyError |
| 404 | SESSION_NOT_FOUND / TAB_NOT_FOUND / NOT_FOUND | BrowserSessionNotFoundError / BrowserActionError / PreviewSdkError |
| 405 / 413 | METHOD_NOT_ALLOWED / PAYLOAD_TOO_LARGE | PreviewSdkError |
| 409 | CONTROL_INTERRUPTED / SESSION_PAUSED | BrowserControlInterrupted / BrowserSessionPausedError |
| 409 | DIALOG_PENDING, NO_PENDING_DIALOG, NO_PENDING_FILE_CHOOSER, STALE_REF, LAST_TAB | BrowserActionError |
| 422 | ACTION_FAILED | BrowserActionError |
| 504 | TIMEOUT | DOMException named TimeoutError |
| 500 | INTERNAL_ERROR | PreviewSdkError |

Unstructured HTTP failures (for example, a proxy error page) produce PreviewSdkError with code HTTP_ERROR and details.status.

### Deployment security

- Use a strong Bearer token, TLS for remote connections, and a trusted gateway for user authentication and session-level authorization. A holder of the server token can list and operate sessions. Viewer IDs identify controllers. Only enable allowUnauthenticated for an isolated, trusted endpoint.
- Configure allowedOrigins and/or urlPolicy on the host for explicit SDK navigation. Page scripts, links, redirects, subresources, evaluation and raw Playwright callbacks require separate network and process isolation when content or callers are untrusted.
- Set uploadRoot to a dedicated directory. The SDK resolves the root and each upload using realpath and checks that each resolved file is regular and inside the root. Without uploadRoot, upload paths use the host process's filesystem access.
- The HTTP open route accepts viewport, timeouts, isolation, restore and metadata. Configure launchOptions on the trusted host. The HTTP screenshot route ignores savePath and returns bytes. Protect profiles and filesystem access using OS permissions.
- Configure corsOrigin to the specific trusted viewer origin for cross-origin browser access. CORS controls browser response access. Authenticate requests independently. Protect SSE streams and screenshot data with the same credentials as control commands.

### Examples and tests

From this source directory run:

```sh
npm ci
npm test
node examples/in-process-automation.mjs
node examples/http-server-and-client.mjs
```

Both examples serve local HTML on ephemeral loopback ports, verify the shared edit, and remove temporary profiles. They check PREVIEW_SDK_CHROMIUM, then TRACKJOB_PREVIEW_CHROMIUM, then the bundled Chromium executable and macOS Google Chrome. If none is supplied or found, Playwright uses its default headless executable. Tests and examples are source-checkout tools. To verify the type consumer with TypeScript and Node ambient types available, run:

```sh
tsc --noEmit --strict --module nodenext --moduleResolution nodenext --target es2022 test/types.check.ts
```

### Provenance and license

The control queue was extracted from T3 Code's SessionControl.ts. The standalone host adapts T3's Chromium screencast and control approach. The MIT license retains T3 Tools Inc.'s copyright. [Original SessionControl.ts](https://github.com/pingdotgg/t3code/blob/df2cbe39616c51c8b41c776edbec3bd59c3e3dea/apps/server/src/preview/SessionControl.ts) · [MIT license](./LICENSE)
