import assert from "node:assert/strict";
import { PreviewBrowser } from "trackjob-preview-sdk";
import { withDemoSite, ref } from "./demo-site.mjs";

await withDemoSite(async (url, options) => {
  const browser = new PreviewBrowser(options);
  try {
    const session = await browser.open("draft");
    await session.navigate(url);
    const snapshot = await session.snapshot();
    await session.click(ref(snapshot, "button"));
    await session.type(ref(snapshot, "textbox"), "Code draft");
    await session.take("editor");
    await session.input("editor", { type: "text", text: " + human edit" });
    await session.release("editor");
    await session.resume();
    const draft = await session.evaluate(
      () => document.querySelector("input").value,
    );
    assert.equal(draft, "Code draft + human edit");
    console.log(draft);
  } finally {
    await browser.close();
  }
});
