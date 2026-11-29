import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  CircleAlert,
  ListFilter,
  Radio,
  Send,
} from "lucide-react";
import { Sources } from "./Sources";
import type { Api } from "./Imports";
import type { Row } from "./components";
import "./operations.css";

const statuses: Record<string, string> = {
  queued: "排队中",
  filling: "填写中",
  ready: "已完成预览",
  needs_user: "待本人处理",
  verifying: "结果待核实",
  verified: "已核实",
  mail_sent: "邮件已发",
  closed: "已关闭",
  running: "抓取中",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
};
const time = (v: string) =>
  new Date(/[zZ]|[+-]\d\d:\d\d$/.test(v) ? v : v + "Z").toLocaleString(
    "zh-CN",
    {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
  );
type Feed = { runs: Row[]; scans: Row[]; sources: Row[]; checks: Row[] };
export function Operations({
  view,
  api,
  library,
  visit,
  openRun,
  openQueue,
  jobs,
}: {
  view: string;
  api: Api;
  library: boolean;
  visit: (s: string) => void;
  openRun: (id: string) => void;
  openQueue: (status: string) => void;
  jobs: Row[];
}) {
  const [data, setData] = useState<Feed | null>(null),
    [error, fail] = useState(""),
    [updated, setUpdate] = useState(""),
    [filter, setFilter] = useState(""),
    [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    try {
      const [runs, scans, sources, checks] = await Promise.all([
        api("/workflow/runs"),
        api("/scans"),
        library ? api("/sources") : [],
        api("/checks"),
      ]);
      if (seq.current === id) {
        setData({ runs, scans, sources, checks: checks.items });
        fail("");
        setUpdate(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
      }
    } catch (e) {
      if (seq.current === id) fail(String(e));
    }
  }, [api, library]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 4000);
    return () => {
      clearInterval(t);
      ++seq.current;
    };
  }, [load]);
  async function act(path: string, body: unknown = {}) {
    setBusy(true);
    try {
      await api(path, "POST", body);
      await load();
    } catch (e) {
      fail(String(e));
    } finally {
      setBusy(false);
    }
  }
  if (!data)
    return (
      <section className="ops">
        <article role="status">{error || "正在读取运行状态…"}</article>
      </section>
    );
  const { runs, scans, sources, checks } = data;
  const active = runs.filter((r) =>
      ["queued", "filling", "ready"].includes(r.state),
    ),
    confirmed = runs.filter((r) => r.state === "verified");
  const runIssues = runs.filter(
      (r) => r.state === "needs_user" || r.state === "verifying",
    ),
    sourceIssues = sources.filter((s) =>
      s.enabled && ["failed", "needs_user"].includes(s.state),
    );
  const checkIssues = checks.filter((c) =>
    ["failed", "needs_human"].includes(c.state),
  );
  const linkedScans = new Set(sourceIssues.map((w) => w.scan_id));
  const scanIssues = scans.filter(
    (s) =>
      !s.reviewed &&
      (s.state === "failed" || s.errors > 0 || s.needs_detail > 0) &&
      !linkedScans.has(s.id),
  );
  const count =
    runIssues.length +
    sourceIssues.length +
    checkIssues.length +
    scanIssues.length;
  const jobName = (r: Row) =>
    jobs.find((j) => j.id === r.job_id)?.title || "岗位详情";
  const scanRows =
    view === "console"
      ? scans.slice(0, 4)
      : scans.filter((s) => !filter || s.state === filter);
  const scanPanel = (
    <article>
      <div className="op-title">
        <h2>
          <Radio size={18} /> 抓取进度
        </h2>
        {view === "console" ? (
          <button onClick={() => visit("scans")}>
            全部抓取 <ArrowUpRight size={15} />
          </button>
        ) : (
          <label>
            <ListFilter size={14} />
            <select
              aria-label="抓取状态"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">全部状态</option>
              {["running", "completed", "failed", "stopped"].map((k) => (
                <option key={k} value={k}>
                  {statuses[k]}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {!scanRows.length && (
        <p>
          {filter
            ? "此状态下没有抓取记录。"
            : "还没有扫描记录。添加信息源或由 Agent 上报首批进度。"}
        </p>
      )}
      {scanRows.map((s) => (
        <div className="scan-item" key={s.id}>
          <div className="op-title">
            <strong>{s.source}</strong>
            <span className={"op-state " + s.state}>
              {s.stop_requested && s.state === "running"
                ? "等待停止"
                : statuses[s.state]}
            </span>
          </div>
          <p>
            {s.stage} · {time(s.updated)}
          </p>
          <div className="op-progress">
            <progress
              aria-label={s.source + " 抓取进度"}
              max={s.total || 1}
              value={
                s.total == null && s.state === "running"
                  ? undefined
                  : s.total === 0
                    ? s.state === "completed"
                      ? 1
                      : 0
                    : s.processed
              }
            />
            <span>
              {s.processed} / {s.total ?? "待确定"}
            </span>
          </div>
          <small>
            新增 {s.added ?? 0}　写入 {s.changed}　未变化 {s.unchanged}　待补{" "}
            {s.needs_detail}　错误 {s.errors}
          </small>
          {s.state === "running" && (
            <button
              disabled={busy || s.stop_requested}
              onClick={() => act("/scans/" + s.id + "/stop")}
            >
              请求停止
            </button>
          )}
        </div>
      ))}
    </article>
  );
  return (
    <section className="ops">
      <div className="ops-update">
        <Activity size={14} /> 最近读取 {updated}
        <button onClick={load}>刷新</button>
      </div>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      {view === "console" && (
        <>
          <div className="metric-grid">
            {[
              {
                label: "运行中抓取",
                n: scans.filter((s) => s.state === "running").length,
                tab: "scans",
                Icon: Radio,
              },
              {
                label: "待执行与填写",
                n: active.length,
                tab: "workflow",
                queue: "pending_exec",
                Icon: Send,
              },
              {
                label: "待处理问题",
                n: count,
                tab: "issues",
                Icon: CircleAlert,
              },
              {
                label: "已核实投递",
                n: confirmed.length,
                tab: "workflow",
                queue: "verified",
                Icon: Activity,
              },
            ].map(({ label, n, tab, queue, Icon }) => (
              <button key={label} className="metric" onClick={() => queue ? openQueue(queue) : visit(tab)}>
                <span>
                  <Icon size={17} />
                  {label}
                </span>
                <strong>{n}</strong>
              </button>
            ))}
          </div>
          <div className="op-grid">
            {scanPanel}
            <article>
              <div className="op-title">
                <h2>
                  <Send size={18} /> 投递进度
                </h2>
                <button onClick={() => visit("workflow")}>
                  执行队列 <ArrowUpRight size={15} />
                </button>
              </div>
              {!runs.length && (
                <p>还没有投递任务，可在执行队列创建授权和任务。</p>
              )}
              {runs.slice(0, 6).map((r) => (
                <button
                  className="op-job"
                  key={r.id}
                  onClick={() => openRun(r.id)}
                >
                  <span>
                    <strong>{r.company}</strong>
                    <small>{jobName(r)}</small>
                  </span>
                  <span className={"op-state " + r.state}>
                    {statuses[r.state] || r.state}
                  </span>
                </button>
              ))}
            </article>
          </div>
        </>
      )}
      {view === "scans" && (
        <>
          {library && <Sources rows={sources} api={api} refresh={load} />}{" "}
          {scanPanel}
        </>
      )}
      {view !== "scans" && (
        <article>
          <div className="op-title">
            <h2>
              <CircleAlert size={18} />{" "}
              {view === "issues" ? "待处理事项" : "需要关注"}
            </h2>
            {view === "console" && (
              <button onClick={() => visit("issues")}>
                问题中心 <ArrowUpRight size={15} />
              </button>
            )}
          </div>
          {!count && <p>当前没有待处理问题。</p>}
          {(view === "console" ? runIssues.slice(0, 3) : runIssues).map((r) => (
            <div className="op-line" key={r.id}>
              <div>
                <strong>
                  {r.company} · {jobName(r)}
                </strong>
                <p>{r.note || statuses[r.state]}</p>
                <small>投递 · {statuses[r.state]}</small>
              </div>
              <button className="secondary" onClick={() => openRun(r.id)}>
                处理任务
              </button>
            </div>
          ))}
          {sourceIssues.map((w) => (
            <div className="op-line" key={w.id}>
              <div>
                <strong>{w.name}</strong>
                <p>{w.note}</p>
                <small>跟踪信息源</small>
              </div>
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  act("/sources/" + w.id + "/action", { action: "now" })
                }
              >
                已处理，重新检查
              </button>
            </div>
          ))}
          {scanIssues.map((s) => (
            <div className="op-line" key={s.id}>
              <div>
                <strong>{s.source}</strong>
                <p>
                  {s.stage} · 待补 {s.needs_detail} · 错误 {s.errors}
                </p>
              </div>
              <div className="op-buttons">
                <button onClick={() => visit("scans")}>查看抓取记录</button>
                <button
                  className="secondary"
                  disabled={busy || s.state === "running"}
                  onClick={() => act("/scans/" + s.id + "/review")}
                >
                  标记已复核
                </button>
              </div>
            </div>
          ))}
          {checkIssues.map((c) => (
            <div className="op-line" key={c.id}>
              <div>
                <strong>申请状态核查</strong>
                <p>{c.last_error || c.result?.note || "需要人工复核"}</p>
              </div>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => act("/checks/" + c.id + "/retry")}
              >
                重新核查
              </button>
            </div>
          ))}
        </article>
      )}
    </section>
  );
}
