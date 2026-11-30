import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type {
  OpenSessionOptions,
  PreviewBrowser,
  PreviewBrowserOptions,
  SavedWorkspace,
} from "./index.js";

export interface WorkspaceListResponse {
  workspaces: SavedWorkspace[];
}
export type HttpWorkspaceOptions = Pick<
  OpenSessionOptions,
  | "viewport"
  | "timeoutMs"
  | "viewerTimeoutMs"
  | "restore"
  | "isolation"
  | "metadata"
>;

export type PreviewHttpHandlerOptions = (
  | { token: string; allowUnauthenticated?: boolean }
  | { token?: string; allowUnauthenticated: true }
) & {
  basePath?: string;
  maxSseBufferBytes?: number;
  maxBodyBytes?: number;
  sseHeartbeatMs?: number;
  corsOrigin?: string;
};
export type StartPreviewServerOptions = PreviewHttpHandlerOptions & {
  host?: string;
  port?: number;
} & (
    | { browser: PreviewBrowser; browserOptions?: PreviewBrowserOptions }
    | { browser?: undefined; browserOptions: PreviewBrowserOptions }
  );
export interface PreviewServerCloseOptions {
  closeBrowser?: boolean;
}
export interface PreviewServerInstance {
  browser: PreviewBrowser;
  server: Server;
  url: string;
  close(options?: PreviewServerCloseOptions): Promise<void>;
}
export function createPreviewHttpHandler(
  browser: PreviewBrowser,
  options: PreviewHttpHandlerOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
export function startPreviewServer(
  options: StartPreviewServerOptions,
): Promise<PreviewServerInstance>;
