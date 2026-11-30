import { requireInput } from "./actions.mjs";
import { VIEWPORT_PRESETS } from "./presets.mjs";

const string = { type: "string" };
const nonempty = { ...string, minLength: 1 };
const nonblank = { ...nonempty, pattern: "\\S" };
const boolean = { type: "boolean" };
const number = { type: "number" };
const integer = (minimum, maximum = Number.MAX_SAFE_INTEGER) => ({
  type: "integer",
  minimum,
  maximum,
});
const choice = (...values) => ({ type: "string", enum: values });
const array = (items) => ({ type: "array", items });
const object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const either = (...anyOf) => ({ anyOf });
const metadata = { type: "object" };
const session = {
  sessionId: {
    ...nonblank,
    description:
      "Live session ID or workspace key. Defaults to the current session.",
  },
};
const tab = {
  ...session,
  tabId: { ...nonblank, description: "Tab ID. Defaults to the active tab." },
};
const control = { resume: boolean, timeoutMs: integer(0, 2147483647) };
const waitStates = ["domcontentloaded", "load", "networkidle", "commit"];
const navigation = { waitUntil: choice(...waitStates, "none"), ...control };
const imageFormat = choice("png", "jpeg");
const preset = choice(...Object.keys(VIEWPORT_PRESETS));
const viewport = {
  preset,
  width: integer(1, 16384),
  height: integer(1, 16384),
  orientation: choice("portrait", "landscape"),
};
const target = either(
  nonempty,
  object({ locator: nonempty, selector: nonempty, x: number, y: number }),
);
const batchMethod = choice(
  "navigate",
  "reload",
  "act",
  "click",
  "fill",
  "press",
  "evaluate",
  "waitFor",
  "snapshot",
);
const readOnly = { readOnlyHint: true };
const nondestructive = { destructiveHint: false };
const idempotent = { destructiveHint: false, idempotentHint: true };

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) freeze(member);
    Object.freeze(value);
  }
  return value;
}

export const MCP_TOOL_DEFINITIONS = freeze(
  [
    ["workspace_list", "List saved and active workspaces.", {}, [], readOnly],
    [
      "session_open",
      "Open or reuse a named workspace and make it the default session.",
      {
        key: nonblank,
        isolation: choice("profile", "context"),
        restore: boolean,
        viewport: either(preset, object(viewport)),
        metadata,
        timeoutMs: control.timeoutMs,
        viewerTimeoutMs: integer(1, 2147483647),
      },
      ["key"],
      idempotent,
    ],
    [
      "session_close",
      "Save and close a live session.",
      session,
      [],
      { destructiveHint: true },
    ],
    [
      "workspace_clone",
      "Clone the source checkpoint into a new workspace and make it the default session.",
      {
        sourceKey: nonblank,
        targetKey: nonblank,
      },
      ["sourceKey", "targetKey"],
      nondestructive,
    ],
    [
      "workspace_delete",
      "Close the workspace and permanently delete its saved state.",
      {
        key: nonblank,
      },
      ["key"],
      { destructiveHint: true, idempotentHint: true },
    ],
    [
      "status",
      "Read session or tab status, including control and pending dialogs.",
      tab,
      [],
      readOnly,
    ],
    [
      "snapshot",
      "Inspect page text, accessibility, and element references. Each snapshot refreshes its tab's references.",
      {
        ...tab,
        maxElements: integer(1),
        maxTextLength: integer(0),
        includeImage: boolean,
        imageFormat,
      },
      [],
      nondestructive,
    ],
    [
      "screenshot",
      "Capture the selected tab as a PNG or JPEG image.",
      {
        ...tab,
        type: imageFormat,
        fullPage: boolean,
        quality: integer(0, 100),
        ...control,
      },
      [],
      nondestructive,
    ],
    [
      "navigate",
      "Navigate the selected tab to an absolute URL.",
      {
        ...tab,
        url: nonempty,
        ...navigation,
      },
      ["url"],
      nondestructive,
    ],
    [
      "history",
      "Go back, go forward, or reload the selected tab.",
      {
        ...tab,
        action: choice("back", "forward", "reload"),
        waitUntil: choice(...waitStates),
        ...control,
      },
      ["action"],
      nondestructive,
    ],
    [
      "wait_for",
      "Wait for a locator, selector, text, or URL substring.",
      {
        ...tab,
        locator: nonempty,
        selector: nonempty,
        text: string,
        urlIncludes: nonempty,
        state: choice("visible", "hidden", "attached", "detached"),
        ...control,
      },
      [],
      nondestructive,
    ],
    [
      "act",
      "Perform a browser action using a selector, an aria-ref locator, or coordinates.",
      {
        ...tab,
        action: choice(
          "click",
          "type",
          "fill",
          "hover",
          "select",
          "drag",
          "press",
          "scroll",
          "upload",
        ),
        locator: nonempty,
        selector: nonempty,
        x: number,
        y: number,
        target,
        source: target,
        button: choice("left", "middle", "right"),
        clickCount: integer(1, 3),
        delayMs: control.timeoutMs,
        modifiers: array(choice("Alt", "Control", "Meta", "Shift")),
        text: string,
        clear: boolean,
        value: string,
        values: either(string, array(string)),
        steps: integer(1, 1000),
        key: nonempty,
        deltaX: number,
        deltaY: number,
        paths: array(nonempty),
        ...control,
      },
      ["action"],
      { destructiveHint: true },
    ],
    [
      "evaluate",
      "Evaluate a JavaScript expression in the selected page.",
      {
        ...tab,
        expression: string,
        awaitPromise: boolean,
        maxResultBytes: integer(0),
        ...control,
      },
      ["expression"],
      { destructiveHint: true },
    ],
    [
      "dialog",
      "Accept or dismiss the selected tab's pending modal dialog.",
      {
        ...tab,
        accept: { ...boolean, default: true },
        promptText: string,
        ...control,
      },
      [],
      { destructiveHint: true },
    ],
    [
      "parallel",
      "Run SDK tab methods concurrently, with positional arguments and results in input order.",
      {
        ...session,
        tasks: array(
          object(
            {
              tabId: nonempty,
              method: batchMethod,
              args: {
                type: "array",
                description: "Positional arguments for the SDK tab method.",
              },
            },
            ["tabId", "method"],
          ),
        ),
        maxConcurrency: integer(1),
      },
      ["tasks"],
      { destructiveHint: true },
    ],
    [
      "tabs",
      "List, open, select, or close tabs in a session.",
      {
        ...tab,
        action: choice("list", "new", "select", "close"),
        url: nonempty,
        groupId: nonempty,
        activate: boolean,
        ...navigation,
      },
      ["action"],
      { destructiveHint: true },
    ],
    [
      "tab_groups",
      "List, create, close, hand off, or resume groups of tabs.",
      {
        ...session,
        action: choice("list", "create", "close", "handoff", "resume"),
        name: nonblank,
        isolated: boolean,
        groupId: nonblank,
      },
      ["action"],
      { destructiveHint: true },
    ],
    [
      "viewport",
      "Resize the selected tab or change its preferred color scheme.",
      {
        ...tab,
        ...viewport,
        colorScheme: choice("system", "light", "dark"),
        resume: boolean,
      },
      [],
      idempotent,
    ],
    [
      "handoff",
      "Pause automation for human control or resume it on the selected tab.",
      {
        ...tab,
        action: choice("handoff", "resume"),
      },
      ["action"],
      idempotent,
    ],
    [
      "state",
      "Save a workspace checkpoint or update and save its metadata.",
      {
        ...session,
        action: choice("save", "set_metadata"),
        metadata,
      },
      ["action"],
      idempotent,
    ],
  ].map(([name, description, properties, required, annotations]) => ({
    name: "preview_" + name,
    description,
    inputSchema: object(properties, required),
    annotations,
  })),
);

export function isObject(value) {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Validate the JSON Schema constructs used above before passing arguments to the SDK.
function invalidArgument(value, schema, path) {
  if (schema.anyOf)
    return schema.anyOf.every((option) => invalidArgument(value, option, path))
      ? path + " does not match an allowed shape"
      : undefined;
  if (schema.enum && !schema.enum.includes(value))
    return path + " must be one of " + schema.enum.join(", ");
  switch (schema.type) {
    case "object": {
      if (!isObject(value)) return path + " must be an object";
      for (const key of schema.required ?? [])
        if (!Object.hasOwn(value, key))
          return path + "." + key + " is required";
      for (const key of Object.keys(value)) {
        if (schema.properties && Object.hasOwn(schema.properties, key)) {
          const error = invalidArgument(
            value[key],
            schema.properties[key],
            path + "." + key,
          );
          if (error) return error;
        } else if (schema.additionalProperties === false) {
          return path + " contains an unsupported property";
        }
      }
      return;
    }
    case "array":
      if (!Array.isArray(value)) return path + " must be an array";
      if (schema.items) {
        for (const [i, item] of value.entries()) {
          const error = invalidArgument(
            item,
            schema.items,
            path + "[" + i + "]",
          );
          if (error) return error;
        }
      }
      return;
    case "integer":
      if (
        !Number.isSafeInteger(value) ||
        value < schema.minimum ||
        value > schema.maximum
      )
        return (
          path +
          " must be an integer from " +
          schema.minimum +
          " through " +
          schema.maximum
        );
      return;
    case "number":
      if (!Number.isFinite(value)) return path + " must be a finite number";
      return;
    default:
      if (typeof value !== schema.type)
        return path + " must be a " + schema.type;
      if (schema.minLength && value.length < schema.minLength)
        return path + " must be non-empty";
      if (schema.pattern && !new RegExp(schema.pattern).test(value))
        return path + " must not be blank";
  }
}

export function validateToolArguments(args, schema) {
  const error = invalidArgument(args, schema, "arguments");
  requireInput(!error, error);
}
