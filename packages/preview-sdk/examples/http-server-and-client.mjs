import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PreviewClient } from "trackjob-preview-sdk/client";
import { startPreviewServer } from "trackjob-preview-sdk/server";
import { withDemoSite, ref } from "./demo-site.mjs";

await withDemoSite(async (url, browserOptions) => {
  const token = randomUUID();
  const server = await startPreviewServer({ token, browserOptions });
  const client = new PreviewClient({ baseUrl: server.url, token });
  try {
    const session = await client.open("shared-draft");
    const events = session.subscribe({
      frames: true,
      viewer: "editor",
      signal: AbortSignal.timeout(15000),
    });
    try {
      assert.equal((await events.next()).value?.event, "status");
      await session.navigate(url);
      const snapshot = await session.snapshot();
      await session.act({
        type: "type",
        target: ref(snapshot, "textbox"),
        text: "Remote draft",
      });
      await session.take("editor");
      await session.input("editor", { type: "text", text: " + human edit" });
      await session.release("editor");
      await session.resume();
      assert.equal(
        await session.evaluate('document.querySelector("input").value'),
        "Remote draft + human edit",
      );
      let frame = false,
        takeover = false;
      for await (const { event, data } of events) {
        if (event === "frame" && data.jpeg.length) frame = true;
        if (event === "state" && data.owner === "editor") takeover = true;
        if (frame && takeover) break;
      }
      assert.ok(
        frame && takeover,
        "Expected a JPEG frame and a takeover event",
      );
      console.log(
        "Shared edit verified. Received a JPEG frame and the editor takeover.",
      );
    } finally {
      await events.return();
      await session.close();
    }
  } finally {
    await server.close();
  }
});
