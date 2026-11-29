import { useState } from "react";
import type { Row } from "./components";
import type { Api } from "./Imports";

const names: Record<string, string> = {
  website: "网站或推送页",
  resource: "资源链接",
  file: "JSON 文件",
  waiting: "等待检查",
  running: "检查中",
  needs_user: "需人工处理",
  failed: "读取失败",
  completed: "检查完成",
  stopped: "已停止",
};
const fresh = {
  name: "",
  kind: "website",
  target: "",
  minutes: 60,
  company: "",
  selector: "",
};
export const when = (v: number | null) =>
  v ? new Date(v * 1000).toLocaleString("zh-CN", { hour12: false }) : "—";
export function Sources({
  rows,
  api,
  refresh,
}: {
  rows: Row[];
  api: Api;
  refresh: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<string | null>(null),
    [form, setForm] = useState(fresh),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article>
      <div className="op-title">
        <h2>跟踪信息源</h2>
        <button
          className="primary"
          onClick={() => {
            setEdit("");
            setForm(fresh);
            setError("");
          }}
        >
          添加信息源
        </button>
      </div>
      {edit !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api(
                "/sources" + (edit ? "/" + edit : ""),
                edit ? "PUT" : "POST",
                form,
              );
              setEdit(null);
            });
          }}
        >
          <fieldset className="op-form" disabled={busy}>
            <label>
              来源名称
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              来源类型
              <select
                value={form.kind}
                onChange={(e) =>
                  setForm({
                    ...form,
                    kind: e.target.value,
                    target: "",
                    selector: "",
                  })
                }
              >
                {["website", "resource", "file"].map((k) => (
                  <option key={k} value={k}>
                    {names[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="full">
              {form.kind === "file"
                ? "来源目录中的文件名"
                : "要检查的页面或链接"}
              <input
                required
                type={form.kind === "file" ? "text" : "url"}
                value={form.target}
                onChange={(e) => setForm({ ...form, target: e.target.value })}
              />
            </label>
            {form.kind === "file" && (
              <label className="full">
                上传或替换 JSON 文件
                <input
                  type="file"
                  accept=".json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f)
                      void act(async () => {
                        const d = new FormData();
                        d.append("file", f);
                        const r = await fetch("/api/v1/sources/files", {
                          method: "POST",
                          body: d,
                        });
                        const j = await r.json();
                        if (!r.ok) throw Error(j.detail);
                        setForm((v) => ({ ...v, target: j.target }));
                      });
                  }}
                />
              </label>
            )}
            <label>
              检查间隔（分钟）
              <input
                type="number"
                min="1"
                max="43200"
                required
                value={form.minutes}
                onChange={(e) =>
                  setForm({ ...form, minutes: Number(e.target.value) })
                }
              />
            </label>
            <label>
              来源所属公司（可选）
              <input
                value={form.company}
                onChange={(e) => setForm({ ...form, company: e.target.value })}
              />
            </label>
            {form.kind === "website" && (
              <label className="full">
                岗位或推送列表的 CSS 选择器（可选）
                <input
                  value={form.selector}
                  onChange={(e) =>
                    setForm({ ...form, selector: e.target.value })
                  }
                />
              </label>
            )}
            <div className="op-buttons full">
              <button className="primary">保存信息源</button>
              <button
                className="secondary"
                type="button"
                onClick={() => setEdit(null)}
              >
                取消
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {!rows.length && (
        <p>
          尚未跟踪信息源。添加招聘网站、推送页、资源链接或定期更新的 JSON
          文件即可开始检查。
        </p>
      )}
      {rows.map((w) => (
        <div className="op-line" key={w.id}>
          <div>
            <strong>{w.name}</strong>
            <p>
              {names[w.kind]} · 每 {w.minutes} 分钟 ·{" "}
              {w.enabled ? names[w.state] : "已暂停"}
            </p>
            <small>{w.target}</small>
            <small>
              上次 {when(w.last_at)}　下次{" "}
              {w.enabled && w.state !== "needs_user"
                ? when(w.next_at)
                : "等待恢复"}
            </small>
            {w.note && <p>{w.note}</p>}
          </div>
          <div className="op-buttons">
            <button
              className="secondary"
              disabled={busy || w.state === "running"}
              onClick={() =>
                act(async () => {
                  await api("/sources/" + w.id + "/action", "POST", {
                    action: "now",
                  });
                })
              }
            >
              {!w.enabled
                ? "启用并检查"
                : w.state === "needs_user"
                  ? "已处理，重新检查"
                  : "立即检查"}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api("/sources/" + w.id + "/action", "POST", {
                    action: w.enabled ? "pause" : "enable",
                  });
                })
              }
            >
              {w.enabled ? "暂停" : "启用"}
            </button>
            <button
              disabled={busy || w.state === "running"}
              onClick={() => {
                setEdit(w.id);
                setForm({
                  name: w.name,
                  kind: w.kind,
                  target: w.target,
                  minutes: w.minutes,
                  company: w.company,
                  selector: w.selector,
                });
              }}
            >
              编辑
            </button>
          </div>
        </div>
      ))}
    </article>
  );
}
