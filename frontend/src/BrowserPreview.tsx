import { useEffect, useRef, useState } from "react";

type Api = (path: string, method?: string, body?: unknown) => Promise<any>;
type View = {
  owner: string | null;
  paused: boolean;
  viewport: { width: number; height: number };
  frame: { sequence: number; jpeg: string } | null;
};

export function BrowserPreview({ api, runId }: { api: Api; runId: string }) {
  const [viewer] = useState(() => crypto.randomUUID());
  const [view, setView] = useState<View | null>(null);
  const [image, setImage] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const frame = useRef<HTMLImageElement>(null);
  const held = useRef(false);
  const pending = useRef(Promise.resolve());
  const path = "/workflow/runs/" + runId + "/browser-view";
  const owned = view?.owner === viewer;

  useEffect(() => {
    let active = true;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next: View = await api(path, "POST", { action: "view", viewer, after: sequence });
        if (!active) return;
        held.current = next.owner === viewer;
        setView(next);
        setConnectionError("");
        if (next.frame) {
          sequence = next.frame.sequence;
          setImage("data:image/jpeg;base64," + next.frame.jpeg);
        }
      } catch (error) {
        if (active) setConnectionError(String(error));
      } finally {
        if (active) timer = setTimeout(poll, document.hidden ? 2000 : 250);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      void pending.current.then(() => {
        if (held.current) return api(path, "POST", { action: "release", viewer });
      }).catch(() => {});
    };
  }, [api, path, viewer]);

  function send(action: string, event?: Record<string, unknown>) {
    const next = pending.current.then(() => api(path, "POST", { action, viewer, event }));
    pending.current = next.then(() => {}, () => {});
    return next.then(
      () => {
        setActionError("");
        return true;
      },
      (error) => {
        setActionError(String(error));
        return false;
      },
    );
  }

  async function switchControl() {
    setBusy(true);
    const action = owned ? "release" : "take";
    if (await send(action)) {
      held.current = action === "take";
      setView((current) => current && {
        ...current, owner: held.current ? viewer : null, paused: true,
      });
      if (held.current) frame.current?.focus();
    }
    setBusy(false);
  }

  function point(e: React.MouseEvent<HTMLImageElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const width = view?.viewport.width ?? 1120;
    const height = view?.viewport.height ?? 740;
    return {
      x: Math.max(0, Math.min(width - 1, (e.clientX - rect.left) * width / rect.width)),
      y: Math.max(0, Math.min(height - 1, (e.clientY - rect.top) * height / rect.height)),
    };
  }

  const status = !view ? "正在连接"
    : owned ? "你正在操作"
      : view.owner ? "另一工作台窗口正在操作"
        : view.paused ? "等待继续任务" : "执行器正在控制";

  return (
    <aside className="wf-browser-preview" aria-label="招聘页面预览">
      <div className="wf-browser-preview-toolbar">
        <span role="status">{status}</span>
        <button
          type="button"
          onClick={() => void switchControl()}
          disabled={busy || !view || (!!view.owner && !owned)}
        >
          {owned ? "交还控制" : "接手浏览器"}
        </button>
      </div>
      {(connectionError || actionError) && <p role="alert">{connectionError || actionError}</p>}
      {image && (
        <img
          ref={frame}
          className="wf-browser-preview-frame"
          draggable={false}
          tabIndex={0}
          alt="当前招聘网站页面"
          src={image}
          onClick={(e) => {
            if (owned) {
              e.currentTarget.focus();
              void send("input", { type: "click", ...point(e) });
            }
          }}
          onWheel={(e) => {
            if (owned) void send("input", {
              type: "wheel", ...point(e),
              dx: Math.max(-4000, Math.min(4000, e.deltaX)),
              dy: Math.max(-4000, Math.min(4000, e.deltaY)),
            });
          }}
          onKeyDown={(e) => {
            if (!owned || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (e.key.length === 1) void send("input", { type: "text", text: e.key });
            else if (/^(Enter|Backspace|Delete|Tab|Escape|Home|End|Arrow(Left|Right|Up|Down))$/.test(e.key)) {
              void send("input", { type: "key", key: e.shiftKey ? "Shift+" + e.key : e.key });
            }
          }}
          onPaste={(e) => {
            if (!owned) return;
            e.preventDefault();
            void send("input", { type: "text", text: e.clipboardData.getData("text").slice(0, 8192) });
          }}
        />
      )}
      {owned && (
        <form
          className="wf-browser-preview-toolbar"
          onSubmit={async (e) => {
            e.preventDefault();
            if (text && await send("input", { type: "text", text })) setText("");
          }}
        >
          <input
            aria-label="输入到招聘页面当前字段"
            placeholder="输入到页面当前字段"
            maxLength={8192}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" disabled={!text}>输入</button>
        </form>
      )}
    </aside>
  );
}
