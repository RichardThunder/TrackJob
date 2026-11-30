import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPreviewMcpServer } from "./mcp.mjs";
import { resolveViewport } from "./presets.mjs";

const settings = [
  ["server-url", "PREVIEW_URL", "Remote Preview HTTP server URL"],
  ["token", "PREVIEW_TOKEN", "Optional remote bearer token"],
  [
    "request-timeout-ms",
    "PREVIEW_REQUEST_TIMEOUT_MS",
    "Remote request timeout (30000)",
  ],
  [
    "profile-root",
    "PREVIEW_PROFILE_ROOT",
    "Local workspace directory (./profiles)",
  ],
  [
    "upload-root",
    "PREVIEW_UPLOAD_ROOT",
    "Restrict local uploads to this directory",
  ],
  [
    "allowed-origins",
    "PREVIEW_ALLOWED_ORIGINS",
    "Comma-separated local navigation origins",
  ],
  [
    "isolation",
    "PREVIEW_ISOLATION",
    "Local isolation: profile (default) or context",
  ],
  [
    "chromium",
    "PREVIEW_SDK_CHROMIUM PREVIEW_CHROMIUM",
    "Local Chromium executable path",
  ],
  ["viewport", "PREVIEW_VIEWPORT", "Local viewport preset"],
  ["timeout-ms", "PREVIEW_TIMEOUT_MS", "Local automation timeout (20000)"],
  [
    "viewer-timeout-ms",
    "PREVIEW_VIEWER_TIMEOUT_MS",
    "Local viewer lease duration (25000)",
  ],
];

const options = {
  ...Object.fromEntries(settings.map(([name]) => [name, { type: "string" }])),
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

function timeout(raw, flag, min = 0) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > 2147483647
  )
    throw new Error(
      `--${flag} must be an integer from ${min} through 2147483647`,
    );
  return value;
}

export function parseMcpCliArgs(argv, env = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options }));
  } catch (error) {
    if (error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
      const flag = /^Option '--([a-z-]+)'/.exec(error.message)?.[1];
      if (Object.hasOwn(options, flag))
        throw new Error(`Invalid or missing value for --${flag}`);
    }
    throw new Error(
      "Invalid arguments. See --help for flags and required values.",
    );
  }
  if (values.help) return { help: true };
  if (values.version) return { version: true };
  const config = Object.fromEntries(
    settings.map(([name, keys]) => [
      name,
      values[name] ??
        keys
          .split(" ")
          .map((key) => env[key])
          .find((v) => v !== undefined && v !== ""),
    ]),
  );

  const baseUrl = config["server-url"];
  if (baseUrl !== undefined) {
    const url = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
    if (
      !/^https?:\/\//i.test(baseUrl) ||
      !url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error(
        "--server-url must be an absolute HTTP or HTTPS URL without credentials, query, or fragment",
      );
    const token = config.token;
    if (token !== undefined && (!token.trim() || /[\r\n]/.test(token)))
      throw new Error("--token must be a non-empty bearer token");
    const timeoutMs = timeout(
      config["request-timeout-ms"],
      "request-timeout-ms",
    );
    return {
      clientOptions: {
        baseUrl: url.href,
        token,
        ...(timeoutMs !== undefined && { timeoutMs }),
      },
    };
  }

  const isolation = config.isolation ?? "profile";
  if (!["profile", "context"].includes(isolation))
    throw new Error("--isolation must be profile or context");
  const profileRoot = config["profile-root"] ?? "./profiles";
  if (!profileRoot.trim())
    throw new Error("--profile-root must be a non-empty path");
  const uploadRoot = config["upload-root"];
  if (uploadRoot !== undefined && !uploadRoot.trim())
    throw new Error("--upload-root must be a non-empty path");
  const allowedOrigins = config["allowed-origins"]
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedOrigins?.length === 0)
    throw new Error("--allowed-origins must list at least one origin");
  const viewport = config.viewport;
  if (viewport !== undefined) {
    try {
      resolveViewport(viewport);
    } catch {
      throw new Error("--viewport must be a known viewport preset");
    }
  }
  const timeoutMs = timeout(config["timeout-ms"], "timeout-ms");
  const viewerTimeoutMs = timeout(
    config["viewer-timeout-ms"],
    "viewer-timeout-ms",
    1,
  );
  const browserOptions = {
    profileRoot,
    uploadRoot,
    allowedOrigins,
    isolation,
    viewport,
    launchOptions: config.chromium ? { executablePath: config.chromium } : {},
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(viewerTimeoutMs !== undefined && { viewerTimeoutMs }),
  };
  return { browserOptions };
}

export async function runMcpCli(argv, env) {
  let config;
  try {
    config = parseMcpCliArgs(argv, env);
  } catch (error) {
    // The parser emits static diagnostics without raw option values.
    console.error(error.message);
    return 1;
  }

  if (config.help) {
    console.log(
      "Usage: preview-sdk-mcp [options]\n\nFlag                  Environment (first wins)              Description",
    );
    for (const [name, keys, description] of settings)
      console.log(("--" + name).padEnd(22) + keys.padEnd(38) + description);
    console.log(
      "-h, --help            Show this help\n-v, --version         Print the package version",
    );
    return 0;
  }
  if (config.version) {
    console.log(
      JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version,
    );
    return 0;
  }

  let server;
  let shutdown;
  const stop = () => (shutdown ??= server.close());
  const signal = () => {
    process.stdin.unref?.();
    void stop().catch(() => {});
  };
  try {
    server = createPreviewMcpServer(config);
    const transport = server.connectStdio();
    process.on("SIGTERM", signal);
    process.on("SIGINT", signal);
    await transport.closed;
    await stop();
    return 0;
  } catch {
    if (server) await stop().catch(() => {});
    console.error(
      "Preview MCP server failed. Check the configuration and stdio connection.",
    );
    return 1;
  } finally {
    process.off("SIGTERM", signal);
    process.off("SIGINT", signal);
  }
}
