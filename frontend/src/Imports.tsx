import { useState } from "react";
import type { Row } from "./components";
export type Api = (
  path: string,
  method?: string,
  body?: unknown,
) => Promise<any>;

export function Imports({
  api,
  onSaved,
  visit,
}: {
  api: Api;
  onSaved: () => void;
  visit: (tab: string) => void;
}) {
  const [kind, setKind] = useState("history"),
    [text, setText] = useState(""),
    [filename, setFile] = useState("粘贴文本"),
    [ai, setAI] = useState(false);
  const [batch, setBatch] = useState<Row | null>(null),
    [selected, select] = useState<number[]>([]),
    [result, setResult] = useState<Row | null>(null);
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  function clear() {
    setBatch(null);
    setResult(null);
    fail("");
  }
  async function preview() {
    clear();
    working(true);
    try {
      const b = await api("/imports/preview", "POST", {
        kind,
        text,
        filename,
        use_ai: ai,
      });
      setBatch(b);
      select(b.rows.map((_: Row, i: number) => i));
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  async function save() {
    if (!batch) return;
    working(true);
    fail("");
    try {
      const r = await api("/imports/" + batch.id + "/commit", "POST", {
        indices: selected,
      });
      setResult(r);
      select(r.errors.map((x: Row) => x.index));
      onSaved();
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <section className="ops">
      <article>
        <h2>导入数据</h2>
        <fieldset disabled={busy} className="op-form">
          <label>
            数据类型
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                clear();
              }}
            >
              <option value="history">历史投递记录</option>
              <option value="jobs">岗位信息</option>
            </select>
          </label>
          <label>
            选择文件
            <input
              type="file"
              accept=".json,.jsonl,.csv,.txt,.md"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                clear();
                if (f.size > 3_200_000) {
                  fail("文件过大，请分批导入");
                  return;
                }
                try {
                  const v = await f.text();
                  setText(v.replace(/^\uFEFF/, ""));
                  setFile(f.name);
                } catch {
                  fail("无法读取文件");
                }
              }}
            />
          </label>
          <label className="full">
            原始数据
            <textarea
              value={text}
              rows={6}
              onChange={(e) => {
                setText(e.target.value);
                setFile("粘贴文本");
                clear();
              }}
              placeholder="粘贴招聘文本、历史投递记录，或含公司和岗位列的 CSV / JSON"
            />
          </label>
          <label className="full">
            <input
              type="checkbox"
              checked={ai}
              onChange={(e) => {
                setAI(e.target.checked);
                clear();
              }}
            />{" "}
            对结构化文件也使用 AI 提取
          </label>
          <div className="full">
            <button
              className="primary"
              disabled={!text.trim()}
              onClick={preview}
            >
              {busy ? "正在处理…" : "解析并预览"}
            </button>
          </div>
        </fieldset>
      </article>
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {batch && (
        <article>
          <h2>入库预览</h2>
          <p>
            {batch.method} · {batch.rows.length} 条可导入 ·{" "}
            {batch.errors.length} 条待核对
          </p>
          {batch.errors.map((x: Row, i: number) => (
            <p key={i}>
              第 {x.row} 条 · {x.reason}
            </p>
          ))}
          {batch.rows.map((r: Row, i: number) => (
            <label className="import-row" key={i}>
              <input
                type="checkbox"
                checked={selected.includes(i)}
                disabled={busy}
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...selected, i]
                      : selected.filter((k) => k !== i),
                  )
                }
              />
              <span>
                <strong>
                  {r.company} · {r.title}
                </strong>
                <small>{[r.location, r.url].filter(Boolean).join(" · ")}</small>
                {kind === "jobs" && r.evidence && <small>{r.evidence}</small>}
                {kind === "history" && (
                  <small>
                    {stage[r.status] || r.status} ·{" "}
                    {r.applied_at || "投递日期未知"} ·{" "}
                    {r.evidence || "缺少依据"}
                  </small>
                )}
              </span>
            </label>
          ))}
          <button
            className="primary"
            disabled={busy || !selected.length}
            onClick={save}
          >
            确认入库（{selected.length}）
          </button>
        </article>
      )}
      {result && (
        <article role="status">
          <h2>导入结果</h2>
          <p>
            {result.items.length} 条已入库 · {result.errors.length} 条失败
          </p>
          {result.errors.map((x: Row) => (
            <p key={x.index}>
              第 {x.index + 1} 条 · {x.reason}
            </p>
          ))}
          <button
            className="secondary"
            onClick={() => visit(kind === "history" ? "applications" : "jobs")}
          >
            查看{kind === "history" ? "申请台账" : "岗位库"}
          </button>
        </article>
      )}
    </section>
  );
}
const stage: Record<string, string> = {
  unknown: "待核实",
  submitted: "已投递",
  screening: "筛选中",
  assessment: "测评",
  interview: "面试",
  offer: "录用",
  rejected: "未通过",
  withdrawn: "撤回",
};
