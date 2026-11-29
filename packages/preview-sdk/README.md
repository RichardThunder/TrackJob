# TrackJob Preview SDK

A standalone Node.js module for local Chromium automation and human handoff. It runs without TrackJob or T3 Code. The TrackJob HTTP adapter and React viewer live in the host app.

## Quick start

Node.js 22 or newer is required. Install the package from this directory with `npm pack`, then install the generated archive in a host project with `npm install /path/to/trackjob-preview-sdk-0.1.0.tgz`. Run `npx playwright install --only-shell chromium` in the host project, or pass a compatible existing Chromium executable via `launchOptions.executablePath`.

```js
import { PreviewBrowser } from "trackjob-preview-sdk";

const browser = new PreviewBrowser({ profileRoot: "./browser-profiles" });
try {
  const session = await browser.open("example");
  await session.agent((page) => page.goto("https://example.com/"));
  const { viewport, frame } = await session.view();
  // A first frame arrives asynchronously. Poll view(frame?.sequence) for updates.
  await session.take("local-viewer");
  await session.release("local-viewer");
  console.log(await session.agent((page) => page.title(), { resume: true }));
} finally {
  await browser.close();
}
```

- `open(key)` reuses a live session for the same key. Different keys have separate on-disk Chromium profiles and can be operated concurrently.
- `view(after, viewer)` returns control state and the latest JPEG if its sequence is newer than `after`. A controlling viewer calls it regularly to renew control.
- `take(viewer)`, `input(viewer, event)` and `release(viewer)` give a human control over the same page. The host resumes agent actions explicitly. Sessions and form values in the live page are process-local.
- The host is responsible for authentication, URL policy, and translating request and viewer input. The initial SDK exposes the primary page per session.

## Provenance

The control queue was extracted from T3 Code's [SessionControl.ts](https://github.com/pingdotgg/t3code/blob/df2cbe39616c51c8b41c776edbec3bd59c3e3dea/apps/server/src/preview/SessionControl.ts). The standalone host adapts T3's Chromium screencast and control approach. The included [MIT license](./LICENSE) retains T3 Tools Inc.'s copyright.
