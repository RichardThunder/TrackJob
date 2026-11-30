import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { startPreviewServer } from "./server.mjs";

const settings = [
  ["host", "PREVIEW_HOST HOST", "Listen address (127.0.0.1)"],
  ["port", "PREVIEW_PORT PORT", "Listen port (8003, or 0 for an available port)"],
  ["token", "PREVIEW_TOKEN", "Bearer token (required by default)"],
  ["allow-unauthenticated", "PREVIEW_ALLOW_UNAUTHENTICATED", "Allow operation without a token (default false)"],
  ["profile-root", "PREVIEW_PROFILE_ROOT", "Workspace directory (./profiles)"],
  ["upload-root", "PREVIEW_UPLOAD_ROOT", "Restrict uploads to this directory"],
  ["base-path", "PREVIEW_BASE_PATH", "HTTP route prefix (default empty)"],
  ["allowed-origins", "PREVIEW_ALLOWED_ORIGINS", "Comma-separated navigation origins"],
  ["isolation", "PREVIEW_ISOLATION", "profile (default) or context"],
  ["chromium", "PREVIEW_SDK_CHROMIUM PREVIEW_CHROMIUM", "Chromium executable path"],
  ["cors-origin", "PREVIEW_CORS_ORIGIN", "HTTP Access-Control-Allow-Origin value"],
  ["max-body-bytes", "PREVIEW_MAX_BODY_BYTES", "Maximum JSON request size (262144)"],
  ["sse-heartbeat-ms", "PREVIEW_SSE_HEARTBEAT_MS", "Event stream heartbeat interval (15000)"],
  ["timeout-ms", "PREVIEW_TIMEOUT_MS", "Automation timeout (20000)"],
  ["viewer-timeout-ms", "PREVIEW_VIEWER_TIMEOUT_MS", "Viewer lease duration (25000)"],
];
const options = Object.fromEntries(settings.map(([name]) => [
  name, { type: name === "allow-unauthenticated" ? "boolean" : "string" },
]));
options.help = { type: "boolean", short: "h" };
options.version = { type: "boolean", short: "v" };

function integer(raw, name, min, max) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`--${name} must be an integer from ${min} through ${max}`);
  return value;
}

export function parseCliArgs(argv, env = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options }));
  } catch (error) {
    if (error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
      const flag = /^Option '--([a-z-]+)'/.exec(error.message)?.[1];
      if (Object.hasOwn(options, flag)) throw new Error(`Invalid or missing value for --${flag}`);
    }
    // Parser diagnostics may quote an argument containing credentials.
    throw new Error("Invalid arguments. See --help for flags and required values.");
  }
  if (values.help) return { help: true };
  if (values.version) return { version: true };
  const config = Object.fromEntries(settings.map(([name, keys]) => [
    name, values[name] ?? keys.split(" ").map(key => env[key]).find(v => v !== undefined && v !== ""),
  ]));
  const allow = config["allow-unauthenticated"] ?? false;
  if (!["true", "false", "1", "0"].includes(String(allow)))
    throw new Error("PREVIEW_ALLOW_UNAUTHENTICATED must be true, false, 1 or 0");
  const allowUnauthenticated = ["true", "1"].includes(String(allow));
  if (!config.token?.trim() && !allowUnauthenticated)
    throw new Error("Set PREVIEW_TOKEN or pass --token (or explicitly enable --allow-unauthenticated)");
  const isolation = config.isolation ?? "profile";
  if (!["profile", "context"].includes(isolation))
    throw new Error("--isolation must be profile or context");
  const allowedOrigins = config["allowed-origins"]?.split(",").map(s => s.trim()).filter(Boolean);
  const browserOptions = {
    isolation,
    profileRoot: config["profile-root"] ?? "./profiles",
    uploadRoot: config["upload-root"],
    allowedOrigins: allowedOrigins?.length ? allowedOrigins : undefined,
    launchOptions: config.chromium ? { executablePath: config.chromium } : {},
  };
  for (const [flag, key, min] of [["timeout-ms", "timeoutMs", 0], ["viewer-timeout-ms", "viewerTimeoutMs", 1]]) {
    if (config[flag] !== undefined) browserOptions[key] = integer(config[flag], flag, min, 2147483647);
  }
  return {
    host: config.host ?? "127.0.0.1",
    port: integer(config.port ?? "8003", "port", 0, 65535),
    token: config.token, allowUnauthenticated, browserOptions,
    basePath: config["base-path"] ?? "", corsOrigin: config["cors-origin"],
    maxBodyBytes: integer(config["max-body-bytes"], "max-body-bytes", 0, Number.MAX_SAFE_INTEGER),
    sseHeartbeatMs: integer(config["sse-heartbeat-ms"], "sse-heartbeat-ms", 1, 2147483647),
  };
}

export async function runCli(argv, env) {
  try {
    const config = parseCliArgs(argv, env);
    if (config.help) {
      console.log("Usage: preview-sdk-server [options]\n\nFlag                  Environment (first wins)            Description");
      for (const [name, keys, description] of settings)
        console.log(("--" + name).padEnd(22) + keys.padEnd(36) + description);
      console.log("-h, --help            Show this help\n-v, --version         Print the package version");
      return 0;
    }
    if (config.version) {
      console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      return 0;
    }
    const host = await startPreviewServer(config);
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      try {
        await host.close();
      } catch {
        console.error("Failed to close preview server");
        process.exitCode = 1;
      } finally {
        process.off("SIGTERM", shutdown);
        process.off("SIGINT", shutdown);
      }
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    console.log(JSON.stringify({ url: host.url, isolation: config.browserOptions.isolation, profileRoot: host.browser.profileRoot }));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
