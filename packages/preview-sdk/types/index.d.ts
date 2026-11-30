import { EventEmitter } from "node:events";
import type { Buffer } from "node:buffer";
import type { BrowserContext, Page, LaunchOptions, Response } from "playwright";

export interface ViewportSize {
  width: number;
  height: number;
}
export type ViewportPresetName =
  | "desktop"
  | "iphone-se"
  | "iphone-14-pro-max"
  | "pixel-7"
  | "ipad-mini"
  | "ipad-pro";
export type ViewportInput =
  | ViewportPresetName
  | (Partial<ViewportSize> & {
      preset?: ViewportPresetName;
      orientation?: "portrait" | "landscape";
    });
export const VIEWPORT_PRESETS: Readonly<
  Record<ViewportPresetName, Readonly<ViewportSize>>
>;
export function resolveViewport(size?: ViewportInput): ViewportSize;
export type ColorScheme = "system" | "dark" | "light";
export interface ScreencastOptions {
  idleTimeoutMs?: number;
  quality?: number;
  everyNthFrame?: number;
}
export type WorkspaceIsolation = "profile" | "context";
export type Metadata = Record<string, unknown>;
export interface SavedWorkspace {
  key: string;
  isolation: WorkspaceIsolation;
  active: boolean;
  id?: string;
  metadata?: Metadata;
}
export interface TabGroup {
  groupId: string;
  name: string;
  isolated: boolean;
  tabIds: string[];
}
export interface BatchTask {
  tabId: string;
  method:
    | "navigate"
    | "reload"
    | "act"
    | "click"
    | "fill"
    | "press"
    | "evaluate"
    | "waitFor"
    | "snapshot";
  args?: unknown[];
}
export interface TabTarget {
  tabId?: string;
}
export interface OpenSessionOptions {
  isolation?: WorkspaceIsolation;
  restore?: boolean;
  metadata?: Metadata;
  viewport?: ViewportInput;
  launchOptions?: LaunchOptions &
    Parameters<typeof import("playwright").chromium.launchPersistentContext>[1];
  timeoutMs?: number;
  viewerTimeoutMs?: number;
  allowedOrigins?: string[];
  urlPolicy?: (url: string) => boolean | Promise<boolean>;
  uploadRoot?: string;
  screencastOptions?: ScreencastOptions;
}
export interface PreviewBrowserOptions extends OpenSessionOptions {
  profileRoot: string;
}
type SessionOptions = OpenSessionOptions &
  Required<Pick<OpenSessionOptions, "timeoutMs" | "viewerTimeoutMs">>;

export class PreviewSdkError extends Error {
  constructor(message: string, code: string, details?: Record<string, unknown>);
  code: string;
  details: Record<string, unknown>;
}
export class BrowserControlInterrupted extends PreviewSdkError {
  constructor(options?: { message?: string; reason?: string });
  reason: string;
}
export class BrowserSessionPausedError extends PreviewSdkError {
  constructor(message?: string);
}
export class BrowserSessionNotFoundError extends PreviewSdkError {
  constructor(id: string);
}
export class BrowserPolicyError extends PreviewSdkError {
  constructor(message: string, details?: Record<string, unknown>);
}
export class BrowserActionError extends PreviewSdkError {
  constructor(
    message: string,
    code?: string,
    details?: Record<string, unknown>,
  );
}
export class BrowserInvalidInputError extends PreviewSdkError {
  constructor(message: string);
}

type Run<T> = () => T;
export class SessionControl {
  constructor(agentId: string | null, onGenerationChange?: () => void);
  agentId: string | null;
  onGenerationChange: () => void;
  tail: Promise<void>;
  pending: Promise<void>;
  handoff: Set<Promise<void>>;
  latestHuman: {
    entry: {
      viewerId: string;
      key: string;
      input: unknown;
      run: (input: never) => unknown;
    };
    result: Promise<void>;
  } | null;
  owner: string | null;
  epoch: number;
  closed: boolean;
  readonly controller: string | null;
  readonly generation: number;
  enqueue<T>(run: Run<T>): Promise<Awaited<T>>;
  track(work: Promise<unknown>): void;
  trackUntilHandoff(work: Promise<unknown>): void;
  assertOpen(): void;
  changeOwner(owner: string | null): void;
  action<T>(
    allowed: () => boolean,
    run: Run<T>,
    deadlineMs?: number,
  ): Promise<Awaited<T>>;
  agentMayAct(agentId: string): boolean;
  agentCanActNow(agentId: string): boolean;
  agent<T>(
    agentId: string,
    run: Run<T>,
    deadlineMs?: number,
  ): Promise<Awaited<T>>;
  observe<T>(run: Run<T>): T;
  system<T>(run: Run<T>): Promise<Awaited<T>>;
  human<T>(viewerId: string, run: Run<T>): Promise<Awaited<T>>;
  humanLatest<I>(
    viewerId: string,
    key: string,
    input: I,
    run: (input: I) => unknown,
    merge?: (waiting: I, next: I) => I,
  ): Promise<void>;
  take(viewerId: string): Promise<void>;
  release(viewerId: string, afterDrain?: Run<unknown>): Promise<void>;
  disconnect(viewerId: string, afterDrain?: Run<unknown>): Promise<void>;
  close(): Promise<void>;
}

export interface ActionControlOptions extends TabTarget {
  resume?: boolean;
  timeoutMs?: number;
}
export type WaitUntilOption =
  | "load"
  | "domcontentloaded"
  | "networkidle"
  | "commit"
  | "none";
export interface NavigateOptions extends ActionControlOptions {
  waitUntil?: WaitUntilOption;
}
export type HistoryOptions = NavigateOptions & {
  waitUntil?: Exclude<WaitUntilOption, "none">;
};
type Point = { x: number; y: number };
type ElementTarget = { locator: string } | { selector: string };
export type ActionTarget = string | Point | ElementTarget;
type Target<T> = Exclude<T, string> | { target: T };
type OptionalTarget<T> =
  | Target<T>
  | { target?: never; locator?: never; selector?: never; x?: never; y?: never };
export type ActionModifier = "Alt" | "Control" | "Meta" | "Shift";
type Button = "left" | "middle" | "right";
type ClickOptions = {
  button?: Button;
  clickCount?: 1 | 2 | 3;
  delayMs?: number;
  modifiers?: ActionModifier[];
};
type TypeOptions = { clear?: boolean; delayMs?: number };
type ElementInput = ElementTarget | string;
export type BrowserAction = { timeoutMs?: number } & (
  | ({ type: "click" } & Target<ActionTarget> & ClickOptions)
  | ({ type: "type"; text: string } & OptionalTarget<ActionTarget> &
      TypeOptions)
  | ({ type: "fill"; value: string } & Target<ElementInput>)
  | ({ type: "hover" } & Target<ActionTarget>)
  | ({ type: "select"; values: string | string[] } & Target<ElementInput>)
  | { type: "drag"; source: ActionTarget; target: ActionTarget; steps?: number }
  | ({
      type: "press";
      key: string;
      modifiers?: ActionModifier[];
    } & OptionalTarget<ElementInput>)
  | ({
      type: "scroll";
      deltaX: number;
      deltaY: number;
    } & OptionalTarget<ActionTarget>)
  | ({ type: "upload"; paths: string[] } & OptionalTarget<ElementInput>)
);
export type WaitForConditions = ActionControlOptions & {
  state?: "attached" | "detached" | "hidden" | "visible";
} & (
    | { selector: string }
    | { locator: string }
    | { text: string }
    | { urlIncludes: string }
  ) & {
    selector?: string;
    locator?: string;
    text?: string;
    urlIncludes?: string;
  };
export interface EvaluateOptions<A = unknown> extends ActionControlOptions {
  arg?: A;
  awaitPromise?: boolean;
  maxResultBytes?: number;
}
export type ScreenshotOptions = ActionControlOptions & {
  savePath?: string;
  fullPage?: boolean;
} & ({ type?: "png"; quality?: never } | { type: "jpeg"; quality?: number });
export interface SnapshotOptions extends TabTarget {
  maxElements?: number;
  maxTextLength?: number;
  includeImage?: boolean;
  imageFormat?: "png" | "jpeg";
}
export interface SnapshotElement {
  ref: string;
  role: string;
  name: string;
  value?: unknown;
  checked?: boolean;
  disabled: boolean;
  box: Point & ViewportSize;
}
export interface SessionDiagnostics {
  console: { timestamp: number; type: "warning" | "error"; text: string }[];
  pageErrors: { timestamp: number; message: string }[];
  networkErrors: {
    timestamp: number;
    method: string;
    url: string;
    status: number | null;
    failureText?: string;
  }[];
}
export interface TabInfo {
  groupId: string;
  tabId: string;
  url: string;
  active: boolean;
}
export interface DialogInfo {
  type: string;
  message: string;
  defaultValue: string;
}
export interface FileChooserInfo {
  multiple: boolean;
}
export interface SessionStatus {
  isolation: WorkspaceIsolation;
  metadata: Metadata;
  id: string;
  key: string;
  activeTabId?: string;
  url?: string;
  title?: string;
  loading: boolean;
  viewport: ViewportSize;
  colorScheme: ColorScheme;
  owner: string | null;
  paused: boolean;
  pendingDialog?: DialogInfo | null;
  pendingFileChooser: FileChooserInfo | null;
  tabs: TabInfo[];
}
export interface SnapshotResult
  extends Omit<
    SessionStatus,
    "id" | "key" | "tabs" | "activeTabId" | "metadata" | "isolation"
  > {
  tabId: string;
  snapshotId: number;
  navigationGeneration: number;
  controlGeneration: number;
  elements: SnapshotElement[];
  truncatedElements: boolean;
  ariaSnapshot: string;
  accessibilityTree: string;
  text: string;
  diagnostics: SessionDiagnostics;
  image?: string;
  imageMimeType?: "image/jpeg" | "image/png";
  width?: number;
  height?: number;
}
export interface HandleDialogOptions extends ActionControlOptions {
  accept?: boolean;
  promptText?: string;
  tabId?: string;
}
export interface ScreencastFrame {
  tabId?: string;
  sequence: number;
  jpeg: string;
}
export interface ViewResult {
  frame: ScreencastFrame | null;
  owner: string | null;
  paused: boolean;
  viewport: ViewportSize;
}
export type ViewerInputEvent =
  | ({ type: "click" | "dblclick" } & Point &
      Pick<ClickOptions, "modifiers" | "button" | "clickCount">)
  | ({ type: "mousedown" | "mouseup"; button?: Button } & Point)
  | ({ type: "mousemove" } & Point)
  | ({ type: "wheel"; dx: number; dy: number } & Point)
  | { type: "key"; key: string; modifiers?: ActionModifier[] }
  | { type: "keydown" | "keyup"; key: string }
  | { type: "text" | "paste"; text: string }
  | { type: "navigate"; url: string }
  | { type: "reload" | "back" | "forward" }
  | ({ type: "dialog" } & Pick<
      HandleDialogOptions,
      "accept" | "tabId" | "promptText"
    >)
  | Extract<BrowserAction, { type: "upload" }>;
export interface SessionEvents {
  frame: [ScreencastFrame];
  state: [Pick<SessionStatus, "owner" | "paused" | "activeTabId"> & TabTarget];
  dialog: [DialogInfo & { tabId: string }];
  filechooser: [FileChooserInfo & { tabId: string }];
  navigation: [{ tabId: string; url: string }];
  tabs: [TabInfo[]];
  console: [SessionDiagnostics["console"][number] & { tabId: string }];
  close: [];
}
// Both runtime classes inherit the standard Node EventEmitter API.
declare class PreviewEmitter<
  Events extends { [K in keyof Events]: unknown[] },
> extends EventEmitter {
  on<K extends string | symbol>(
    event: K,
    listener: (...args: K extends keyof Events ? Events[K] : any[]) => void,
  ): this;
  off<K extends string | symbol>(
    event: K,
    listener: (...args: K extends keyof Events ? Events[K] : any[]) => void,
  ): this;
  once<K extends string | symbol>(
    event: K,
    listener: (...args: K extends keyof Events ? Events[K] : any[]) => void,
  ): this;
}
export class PreviewBrowser extends PreviewEmitter<{
  "session:open": [PreviewSession];
  "session:close": [PreviewSession];
}> {
  constructor(options: PreviewBrowserOptions);
  profileRoot: string;
  launchOptions: NonNullable<OpenSessionOptions["launchOptions"]>;
  viewport: ViewportSize;
  options: SessionOptions;
  openWorkspace(
    key: string,
    options?: OpenSessionOptions,
  ): Promise<PreviewSession>;
  getWorkspace(idOrKey: string): PreviewSession | undefined;
  listSavedWorkspaces(): Promise<SavedWorkspace[]>;
  listWorkspaces(): PreviewSession[];
  deleteWorkspace(key: string): Promise<void>;
  cloneWorkspace(sourceKey: string, targetKey: string): Promise<PreviewSession>;
  open(key: string, options?: OpenSessionOptions): Promise<PreviewSession>;
  get(id: string): PreviewSession | undefined;
  getByKey(key: string): PreviewSession | undefined;
  list(): PreviewSession[];
  close(id?: string): Promise<void>;
}
export class PreviewSession extends PreviewEmitter<SessionEvents> {
  constructor(
    context: BrowserContext,
    key: string,
    viewport: ViewportSize,
    options: SessionOptions,
  );
  context: BrowserContext;
  id: string;
  key: string;
  readonly viewport: ViewportSize;
  options: SessionOptions;
  readonly colorScheme: ColorScheme;
  readonly control: SessionControl;
  refSequence: number;
  readonly paused: boolean;
  readonly page: Page;
  readonly activeTabId: string | undefined;
  isolation: WorkspaceIsolation;
  metadata: Metadata;
  setMetadata(value: Metadata): Promise<void>;
  createTabGroup(
    name: string,
    options?: { isolated?: boolean },
  ): Promise<TabGroup>;
  handoffGroup(id: string): Promise<void>;
  resumeGroup(id: string): Promise<void>;
  closeTabGroup(id: string): Promise<void>;
  listTabGroups(): TabGroup[];
  tab(id: string): PreviewTab;
  saveState(): Promise<void>;
  parallel(
    tasks: BatchTask[],
    options?: { maxConcurrency?: number },
  ): Promise<unknown[]>;
  status(options?: TabTarget): Promise<SessionStatus>;
  snapshot(options?: SnapshotOptions): Promise<SnapshotResult>;
  navigate(url: string, options?: NavigateOptions): Promise<Response | null>;
  goBack(options?: HistoryOptions): Promise<Response | null>;
  goForward(options?: HistoryOptions): Promise<Response | null>;
  reload(options?: HistoryOptions): Promise<Response | null>;
  act<A extends BrowserAction>(
    action: A,
    options?: ActionControlOptions,
  ): Promise<
    A["type"] extends "select"
      ? string[]
      : "select" extends A["type"]
        ? void | string[]
        : void
  >;
  click(
    target: ActionTarget,
    opts?: ClickOptions & ActionControlOptions,
  ): Promise<void>;
  type(
    target: ActionTarget,
    text: string,
    opts?: TypeOptions & ActionControlOptions,
  ): Promise<void>;
  fill(
    target: ElementInput,
    value: string,
    opts?: ActionControlOptions,
  ): Promise<void>;
  hover(target: ActionTarget, opts?: ActionControlOptions): Promise<void>;
  select(
    target: ElementInput,
    values: string | string[],
    opts?: ActionControlOptions,
  ): Promise<string[]>;
  drag(
    source: ActionTarget,
    target: ActionTarget,
    opts?: ActionControlOptions & { steps?: number },
  ): Promise<void>;
  press(
    key: string,
    opts?: ActionControlOptions &
      OptionalTarget<ElementInput> & { modifiers?: ActionModifier[] },
  ): Promise<void>;
  scroll(
    deltaX: number,
    deltaY: number,
    opts?: ActionControlOptions & OptionalTarget<ActionTarget>,
  ): Promise<void>;
  upload(
    paths: string[],
    opts?: ActionControlOptions & OptionalTarget<ElementInput>,
  ): Promise<void>;
  waitFor(
    conditions: WaitForConditions,
    opts?: ActionControlOptions,
  ): Promise<void>;
  evaluate<T = unknown>(expression: string, opts?: EvaluateOptions): Promise<T>;
  evaluate<A, T>(
    expression: (arg: A) => T,
    opts: EvaluateOptions<A> & { arg: A; awaitPromise: false },
  ): Promise<T extends PromiseLike<unknown> ? undefined : T>;
  evaluate<T>(
    expression: () => T,
    opts: EvaluateOptions & { awaitPromise: false },
  ): Promise<T extends PromiseLike<unknown> ? undefined : T>;
  evaluate<A, T>(
    expression: (arg: A) => T,
    opts: EvaluateOptions<A> & { arg: A; awaitPromise?: true },
  ): Promise<Awaited<T>>;
  evaluate<T>(
    expression: () => T,
    opts?: EvaluateOptions & { awaitPromise?: true },
  ): Promise<Awaited<T>>;
  evaluate<A, T>(
    expression: (arg: A) => T,
    opts: EvaluateOptions<A> & { arg: A },
  ): Promise<Awaited<T> | (T extends PromiseLike<unknown> ? undefined : never)>;
  screenshot(opts?: ScreenshotOptions): Promise<Buffer>;
  resize(
    size: ViewportInput,
    opts?: ActionControlOptions,
  ): Promise<ViewportSize>;
  setAppearance(
    scheme: ColorScheme,
    opts?: ActionControlOptions,
  ): Promise<void>;
  handleDialog(opts?: HandleDialogOptions): Promise<void>;
  tabs(): TabInfo[];
  newTab(
    url?: string,
    opts?: NavigateOptions & { groupId?: string; activate?: boolean },
  ): Promise<string>;
  selectTab(id: string, opts?: ActionControlOptions): Promise<string>;
  closeTab(id: string, opts?: ActionControlOptions): Promise<void>;
  agent<T>(
    run: (page: Page) => T,
    opts?: ActionControlOptions,
  ): Promise<Awaited<T>>;
  handoff(options?: TabTarget): Promise<void>;
  resume(options?: TabTarget): Promise<void>;
  renewViewerLease(viewer: string, options?: TabTarget): void;
  take(viewer: string, options?: TabTarget): Promise<void>;
  release(viewer: string, options?: TabTarget): Promise<void>;
  view(
    after?: number,
    viewer?: string,
    options?: TabTarget,
  ): Promise<ViewResult>;
  input(
    viewer: string,
    event: Extract<
      ViewerInputEvent,
      { type: "navigate" | "back" | "forward" | "reload" }
    >,
    options?: TabTarget,
  ): Promise<Response | null>;
  input(
    viewer: string,
    event: Exclude<
      ViewerInputEvent,
      { type: "navigate" | "back" | "forward" | "reload" }
    >,
    options?: TabTarget,
  ): Promise<void>;
  input(
    viewer: string,
    event: ViewerInputEvent,
    options?: TabTarget,
  ): Promise<void | Response | null>;
  close(): Promise<void>;
}

export type PreviewTab = Pick<
  PreviewSession,
  | "viewport"
  | "colorScheme"
  | "on"
  | "off"
  | "once"
  | "page"
  | "context"
  | "control"
  | "paused"
  | "activeTabId"
  | "status"
  | "snapshot"
  | "navigate"
  | "goBack"
  | "goForward"
  | "reload"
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
  | "waitFor"
  | "evaluate"
  | "screenshot"
  | "resize"
  | "setAppearance"
  | "handleDialog"
  | "agent"
  | "handoff"
  | "resume"
  | "renewViewerLease"
  | "take"
  | "release"
  | "view"
  | "input"
>;
