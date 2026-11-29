import type {
  PreviewSession,
  PreviewSdkError,
  SessionStatus,
  SessionEvents,
  HistoryOptions,
  NavigateOptions,
  OpenSessionOptions,
  ActionControlOptions,
  WaitForConditions,
  EvaluateOptions,
  ScreenshotOptions,
  ColorScheme,
  HandleDialogOptions,
  TabInfo,
  ViewerInputEvent,
} from "./index.js";
import type { Buffer } from "node:buffer";
export {
  PreviewSdkError,
  BrowserControlInterrupted,
  BrowserSessionPausedError,
  BrowserSessionNotFoundError,
  BrowserPolicyError,
  BrowserActionError,
  BrowserInvalidInputError,
} from "./index.js";
export interface RemoteErrorPayload {
  code?: string;
  message?: string;
  reason?: string;
  details?: Record<string, unknown>;
}
export function remoteError(
  payload?: RemoteErrorPayload,
): PreviewSdkError | DOMException;
export interface PreviewClientOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}
export interface PreviewClientRequestOptions {
  stream?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface SubscribeOptions {
  frames?: boolean;
  viewer?: string;
  signal?: AbortSignal;
}
export type PreviewSseEvent =
  | { event: "status"; data: SessionStatus }
  | { event: "close"; data: null }
  | {
      [K in Exclude<keyof SessionEvents, "close">]: {
        event: K;
        data: SessionEvents[K][0];
      };
    }[Exclude<keyof SessionEvents, "close">];
type Ok = { ok: true };
type NavigationResult = Ok & { url: string | null };
type OwnerResult = Ok & Pick<SessionStatus, "owner" | "paused">;
export class PreviewClient {
  constructor(options: PreviewClientOptions);
  baseUrl: string;
  token?: string;
  fetch: typeof fetch;
  timeoutMs: number;
  request(
    path: string,
    method: string | undefined,
    body: unknown,
    opts: PreviewClientRequestOptions & { stream: true },
  ): Promise<Response>;
  request<T = unknown>(
    path: string,
    method?: string,
    body?: unknown,
    opts?: PreviewClientRequestOptions & { stream?: false },
  ): Promise<T>;
  request(
    path: string,
    method: string | undefined,
    body: unknown,
    opts: PreviewClientRequestOptions,
  ): Promise<unknown>;
  health(): Promise<Ok>;
  open(
    key: string,
    options?: Pick<
      OpenSessionOptions,
      "viewport" | "timeoutMs" | "viewerTimeoutMs"
    >,
  ): Promise<RemotePreviewSession>;
  list(): Promise<SessionStatus[]>;
  session(id: string): RemotePreviewSession;
  get(id: string): Promise<RemotePreviewSession>;
  close(id: string): Promise<Ok>;
}
export interface RemotePreviewSession
  extends Pick<
    PreviewSession,
    | "status"
    | "snapshot"
    | "act"
    | "click"
    | "type"
    | "fill"
    | "hover"
    | "select"
    | "drag"
    | "press"
    | "scroll"
    | "upload"
    | "view"
    | "newTab"
    | "selectTab"
  > {}
type RemoteScreenshotOptions = ScreenshotOptions & { savePath?: never };
export class RemotePreviewSession {
  constructor(client: PreviewClient, id: string, key?: string);
  client: PreviewClient;
  id: string;
  key?: string;
  path: string;
  post<T = unknown>(path: string, body?: object): Promise<T>;
  navigate(url: string, opts?: NavigateOptions): Promise<NavigationResult>;
  goBack(opts?: HistoryOptions): Promise<NavigationResult>;
  goForward(opts?: HistoryOptions): Promise<NavigationResult>;
  reload(opts?: HistoryOptions): Promise<NavigationResult>;
  waitFor(
    conditions: WaitForConditions,
    opts?: ActionControlOptions,
  ): Promise<Ok>;
  evaluate<T = unknown>(expression: string, opts?: EvaluateOptions): Promise<T>;
  screenshot(opts?: RemoteScreenshotOptions): Promise<Buffer>;
  resize(
    size: Parameters<PreviewSession["resize"]>[0],
    opts?: Pick<ActionControlOptions, "resume">,
  ): ReturnType<PreviewSession["resize"]>;
  setAppearance(
    scheme: ColorScheme,
    opts?: Pick<ActionControlOptions, "resume">,
  ): Promise<ColorScheme>;
  handleDialog(opts?: HandleDialogOptions): Promise<Ok>;
  tabs(): Promise<TabInfo[]>;
  closeTab(
    id: string,
    opts?: ActionControlOptions,
  ): Promise<Ok & { tabs: TabInfo[]; activeTabId?: string }>;
  handoff(): Promise<Ok>;
  resume(): Promise<Ok>;
  take(viewer: string): Promise<OwnerResult>;
  release(viewer: string): Promise<OwnerResult>;
  input(viewer: string, event: ViewerInputEvent): Promise<Ok>;
  close(): Promise<Ok>;
  subscribe(
    opts?: SubscribeOptions,
  ): AsyncGenerator<PreviewSseEvent, void, unknown>;
}
