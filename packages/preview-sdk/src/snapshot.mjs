import { BrowserActionError, BrowserInvalidInputError } from "./errors.mjs";

export function attachDiagnostics(session, tab) {
  const buffers = (tab.diagnostics = {
    console: [],
    pageErrors: [],
    networkErrors: [],
  });
  function append(key, fields) {
    const item = { ...fields, timestamp: Date.now() };
    buffers[key].push(item);
    if (buffers[key].length > 50) buffers[key].shift();
    if (key === "console") session.emit("console", { tabId: tab.id, ...item });
  }
  tab.page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type()))
      append("console", { type: msg.type(), text: msg.text() });
  });
  tab.page.on("pageerror", (err) =>
    append("pageErrors", { message: err.message }),
  );
  tab.page.on("requestfailed", (req) =>
    append("networkErrors", {
      url: req.url(),
      method: req.method(),
      status: null,
      failureText: req.failure()?.errorText,
    }),
  );
  tab.page.on("response", (res) => {
    if (res.status() >= 400)
      append("networkErrors", {
        url: res.url(),
        method: res.request().method(),
        status: res.status(),
        failureText: res.statusText(),
      });
  });
}

export function invalidate(tab) {
  tab.snapshotId++;
  for (const handle of tab.refs.values()) void handle.dispose().catch(() => {});
  tab.refs.clear();
}

export function stale() {
  return new BrowserActionError(
    "Refresh the snapshot before using this reference",
    "STALE_REF",
  );
}

// Runs inside the frame so accessible labels can refer to its document.
function describeElement(el) {
  const tag = el.localName,
    type = el.type;
  const roles = {
    button: "button",
    a: "link",
    select: el.multiple ? "listbox" : "combobox",
    textarea: "textbox",
    summary: "button",
  };
  const inputs = {
    checkbox: "checkbox",
    radio: "radio",
    button: "button",
    submit: "button",
    reset: "button",
    range: "slider",
    number: "spinbutton",
    search: "searchbox",
  };
  const labelled = (el.getAttribute("aria-labelledby") || "")
    .split(/\s+/)
    .map((id) => el.getRootNode().getElementById(id)?.textContent)
    .filter(Boolean)
    .join(" ");
  return {
    role:
      el.getAttribute("role") ||
      roles[tag] ||
      inputs[type] ||
      (tag === "input" || el.isContentEditable ? "textbox" : "generic"),
    name: (
      labelled ||
      el.getAttribute("aria-label") ||
      Array.from(el.labels || [], (label) => label.textContent).join(" ") ||
      (tag === "input" && ["button", "submit", "reset"].includes(type)
        ? el.value
        : "") ||
      el.getAttribute("alt") ||
      el.innerText ||
      el.querySelector("img[alt]")?.alt ||
      el.title ||
      el.placeholder ||
      ""
    ).trim(),
    value: el.value,
    checked:
      el.checked ??
      (el.hasAttribute("aria-checked")
        ? el.getAttribute("aria-checked") === "true"
        : undefined),
    disabled: el.matches(":disabled,[aria-disabled=true]"),
  };
}

export async function captureSnapshot(
  session,
  tab,
  {
    maxElements = 200,
    maxTextLength = 20000,
    includeImage = false,
    imageFormat = "png",
  } = {},
) {
  return session.control.observe(async () => {
    if (
      !Number.isSafeInteger(maxElements) ||
      maxElements < 1 ||
      !Number.isSafeInteger(maxTextLength) ||
      maxTextLength < 0 ||
      !["png", "jpeg"].includes(imageFormat)
    )
      throw new BrowserInvalidInputError("Invalid snapshot options");
    invalidate(tab);
    const { snapshotId, page } = tab;
    const refs = new Map();
    const elements = [];
    const {
      url,
      title,
      loading,
      viewport,
      colorScheme,
      owner,
      paused,
      pendingDialog,
      pendingFileChooser,
    } = await session.status();
    const result = {
      tabId: tab.id,
      url,
      title,
      loading,
      viewport,
      colorScheme,
      owner,
      paused,
      pendingDialog,
      pendingFileChooser,
      snapshotId,
      navigationGeneration: tab.navigationGeneration,
      controlGeneration: session.control.generation,
      elements,
      truncatedElements: false,
      ariaSnapshot: "",
      accessibilityTree: "",
      text: "",
      diagnostics: structuredClone(tab.diagnostics),
    };
    if (snapshotId !== tab.snapshotId || tab.id !== session.activeTabId)
      throw stale();
    if (pendingDialog) return result;
    try {
      const interactive =
        "button,a[href],input,textarea,select,summary,[contenteditable]:not([contenteditable=false]),[tabindex]";
      const roles =
        "button link checkbox radio switch textbox combobox listbox option menuitem menuitemcheckbox menuitemradio tab slider spinbutton treeitem searchbox".split(
          " ",
        );
      const selector = [
        interactive,
        ...roles.map((role) => '[role="' + role + '"]'),
      ].join(",");
      for (const frame of page.frames()) {
        const start = elements.length;
        let handles = [];
        const retained = new Set();
        try {
          handles = await frame
            .locator(selector)
            .filter({ visible: true })
            .elementHandles();
          for (const handle of handles) {
            if (elements.length >= maxElements) {
              result.truncatedElements = true;
              break;
            }
            const ref = "e" + ++session.refSequence;

            const box = await handle.boundingBox();
            if (!box || !(await handle.isVisible())) {
              continue;
            }
            const info = await handle.evaluate(describeElement);
            refs.set(ref, handle);
            retained.add(handle);
            elements.push({ ref, ...info, box });
          }
        } catch (error) {
          if (
            frame === page.mainFrame() ||
            !(
              frame.isDetached() ||
              /frame was detached|execution context was destroyed/i.test(
                error.message,
              )
            )
          )
            throw error;
          for (const item of elements.splice(start)) refs.delete(item.ref);
          retained.clear();
        } finally {
          await Promise.allSettled(
            handles
              .filter((handle) => !retained.has(handle))
              .map((handle) => handle.dispose()),
          );
        }
        if (result.truncatedElements) break;
      }
      const body = page.locator("body, :root:not(:has(body))").first();
      const ariaSnapshot = (await body.ariaSnapshot()).slice(0, maxTextLength);
      const text = await body.evaluate(
        (el, cap) => (el.innerText ?? "").slice(0, cap),
        maxTextLength,
      );
      Object.assign(result, {
        ariaSnapshot,
        accessibilityTree: ariaSnapshot,
        text,
      });
      if (includeImage)
        Object.assign(result, {
          image: (await page.screenshot({ type: imageFormat })).toString(
            "base64",
          ),
          imageMimeType: "image/" + imageFormat,
          ...page.viewportSize(),
        });
      if (snapshotId !== tab.snapshotId || session.activeTabId !== tab.id)
        throw stale();
      tab.refs = refs;
      return result;
    } catch (error) {
      await Promise.allSettled(
        [...refs.values()].map((handle) => handle.dispose()),
      );
      throw error;
    }
  });
}
