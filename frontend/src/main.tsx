import {Login} from "./Login";
import {Workflow} from "./Workflow";
import {Library} from "./Library";
import {Operations} from "./Operations";
import {Imports} from "./Imports";
import {Activity, Radio, CircleAlert, FolderOpen, FileInput, Send} from "lucide-react";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  LayoutDashboard,
  BriefcaseBusiness,
  ClipboardList,
  RefreshCw,
  Search,
  ArrowUpRight,
  Plus,
  X,
  ChevronRight,
  LogOut,
  Check,
  Clock,
  AlertCircle,
  KeyRound,
  ExternalLink,
} from "lucide-react";
import "./style.css";
import {
  statuses,
  date,
  Badge,
  Empty,
  ApplicationTable,
  type Row,
} from "./components";
async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch("/api/v1" + path, {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let message = "请求失败，请稍后重试";
    try {
      const d = await r.json();
      message =
        typeof d.detail === "string" ? d.detail : JSON.stringify(d.detail || d);
    } catch {}
    if (r.status === 401 && path !== "/session") window.dispatchEvent(new Event("trackjob-session-ended"));
    throw new Error(message);
  }
  return r.status === 204 ? {} : r.json();
}
const items = (d: any): Row[] =>
  Array.isArray(d) ? d : d.items || d.applications || d.jobs || d.checks || [];
const navigation = [
  ["console","AI 运行看板",Activity],["scans","抓取与信息源",Radio],["workflow","AI 投递",Send],
  ["issues","问题中心",CircleAlert],["imports","数据导入",FileInput],["library","资料库",FolderOpen],
  ["jobs","岗位库",BriefcaseBusiness],["applications","申请台账",ClipboardList],["checks","核查队列",RefreshCw],["overview","求职统计",LayoutDashboard],
] as const;
const currentTab = () => {
  const view = new URLSearchParams(location.search).get("view");
  return navigation.find(([id])=>id===view)?.[0] || "console";
};
function App() {
  const [auth, setAuth] = useState<boolean | null>(null),
    [tab, changeTab] = useState<string>(currentTab),
    [library,setLibrary] = useState(false),
    [libraryOpened,setLibraryOpened] = useState(false),
    [queueStatus,setQueueStatus] = useState(new URLSearchParams(location.search).get("status")||""),
    [runId,setRunId] = useState(new URLSearchParams(location.search).get("run")||""),
    [apps, setApps] = useState<Row[]>([]),
    [jobs, setJobs] = useState<Row[]>([]),
    [checks, setChecks] = useState<Row[]>([]),
    [dash, setDash] = useState<Row>({}),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState(""),
    [detail, setDetail] = useState<Row | null>(null),
    [modal, setModal] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [form, setForm] = useState<Row>({}),
    [sourceFilter, setSourceFilter] = useState(""),
    [jobDetail, setJobDetail] = useState<Row | null>(null);
  function setTab(view:string,id="",status="") {
    const url=new URL(location.href);url.searchParams.set("view",view);
    if(id)url.searchParams.set("run",id);else url.searchParams.delete("run");
    if(status)url.searchParams.set("status",status);else url.searchParams.delete("status");
    history.pushState(null,"",url);changeTab(view);setRunId(id);setQueueStatus(status);
  }
  useEffect(()=>{
    const sync=()=>{const params=new URLSearchParams(location.search);changeTab(currentTab());setRunId(params.get("run")||"");setQueueStatus(params.get("status")||"");};
    window.addEventListener("popstate",sync);return()=>window.removeEventListener("popstate",sync);
  },[]);
  useEffect(()=>{if(tab==="library" && auth)setLibraryOpened(true);if(!auth)setLibraryOpened(false);},[tab,auth]);
  const title=navigation.find(([id])=>id===tab)?.[1];
  const fail = (e: unknown) =>
    setError(e instanceof Error ? e.message : String(e));
  async function reload() {
    setBusy(true);
    try {
      const [a, j, d, c] = await Promise.all([
        api("/applications"),
        api("/jobs"),
        api("/dashboard"),
        api("/checks"),
      ]);
      setApps(items(a));
      setJobs(items(j));
      setDash(d);
      setChecks(items(c));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const signedOut = () => setAuth(false);
    window.addEventListener("trackjob-session-ended", signedOut);
    api("/session")
      .then((d) => {setLibrary(Boolean(d.library));setAuth(d.authenticated);})
      .catch(() => setAuth(false));
    return () => window.removeEventListener("trackjob-session-ended", signedOut);
  }, []);
  useEffect(() => {
    if (auth) void reload();
  }, [auth,tab]);
  async function mutate(fn: () => Promise<any>, message: string) {
    setError("");
    setBusy(true);
    try {
      await fn();
      setNotice(message);
      setModal("");
      setForm({});
      await reload();
      if (detail) {
        setDetail(await api("/applications/" + detail.id));
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function open(a: Row) {
    setError("");
    try {
      setDetail(await api("/applications/" + a.id));
    } catch (e) {
      fail(e);
    }
  }
  const counts = Object.fromEntries(
    Object.keys(statuses).map((s) => [
      s,
      apps.filter((a) => a.status === s).length,
    ]),
  );
  const shanghaiDay = (value: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(value));
  const today = shanghaiDay(new Date().toISOString());
  const firstDay = shanghaiDay(
    new Date(Date.now() - 29 * 86400000).toISOString(),
  );
  const trend = (dash.trend || []).filter(
    (p: Row) => p.date >= firstDay && p.date <= today,
  );
  const trendMaximum = Math.max(1, ...trend.map((p: Row) => p.count));
  const visible = apps.filter(
    (a) =>
      (!filter ||
        (filter.startsWith("date:")
          ? (a.applied_at ? shanghaiDay(a.applied_at) : a.official_day) === filter.slice(5)
          : filter === "active"
            ? ["screening", "assessment", "interview"].includes(a.status)
            : filter === "verified"
              ? a.status !== "unknown"
              : filter === "unknown_date"
                ? !a.applied_at && !a.official_day
                : filter === "due"
                  ? !!a.next_check_at &&
                    !a.needs_human &&
                    new Date(a.next_check_at) <= new Date()
                  : filter === "interview_ever"
                    ? (a.events || []).some(
                        (e: Row) => e.status === "interview" && !e.superseded,
                      )
                    : a.status === filter)) &&
      (!sourceFilter || a.job?.source === sourceFilter) &&
      JSON.stringify([a.job?.company, a.job?.title, a.company, a.title])
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const jobVisible = jobs.filter(
    (j) =>
      (!sourceFilter || j.source === sourceFilter) &&
      (!filter ||
        (filter === "unapplied"
          ? !apps.some((a) => a.job_id === j.id)
          : apps.some((a) => a.job_id === j.id && a.status === filter))) &&
      JSON.stringify([j.company, j.title, j.location])
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const jobOf = (a: Row) => a.job || jobs.find((j) => j.id === a.job_id) || a;
  const go = (s: string) => {
    setTab("applications");
    setFilter(s);
    setSourceFilter("");
    setQuery("");
  };
  const input = (
    key: string,
    label: string,
    required = false,
    type = "text",
  ) => (
    <label>
      {label}
      <input
        type={type}
        required={required}
        value={form[key] || ""}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );
  if (auth === null) return <div className="loading">正在载入工作台…</div>;
  if (!auth)
    return <Login destination="投递工作台" onLogin={async (credentials)=>{
      const logged=await api("/session", "POST", credentials);setLibrary(Boolean(logged.library));
      setError("");
      setAuth(true);
    }}/>;
  return (
    <div className="shell">
      <aside>
        <a className="brand" onClick={() => setTab("console")}>
          TrackJob<span>↗</span>
        </a>
        <div className="workspace-label">投递工作台</div>
        <nav>
          {navigation.filter(([id])=>library || id!=="imports").map(([id, label, Icon]: any) => (
            <button
              key={id}
              title={label} aria-label={label} aria-current={tab===id?"page":undefined}
              className={tab === id ? "active" : ""}
              onClick={() => {
                setTab(id);
                setQuery("");
                setFilter("");
                setSourceFilter("");
              }}
            >
              <Icon size={18} />
              {label}
              {id === "applications" && <b>{apps.length}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="live-dot" />
          私人求职工作台
        </div>
        <button
          className="logout"
          aria-label="退出登录"
          onClick={() =>
            void api("/session", "DELETE").then(() => location.reload()).catch(fail)
          }
        >
          <LogOut size={16} />
          退出登录
        </button>
      </aside>
      <main>
        <header>
          <div className="breadcrumb">
            工作台 <ChevronRight size={13} />{" "}
            {title}
          </div>
          <span className="today">
            {new Date().toLocaleDateString("zh-CN", {
              timeZone: "Asia/Shanghai",
              year: "numeric",
              month: "long",
              day: "numeric",
              weekday: "long",
            })}
          </span>
        </header>
        {error && (
          <div className="banner error">
            <AlertCircle size={16} />
            {error}
            <button onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        {notice && (
          <div className="banner success">
            <Check size={16} />
            {notice}
            <button onClick={() => setNotice("")}>
              <X size={16} />
            </button>
          </div>
        )}
        <div className="page-head">
          <div>
            <h1>
              {title}
            </h1>

          </div>
          {["jobs","applications","overview","checks"].includes(tab) && <button
            className="primary"
            onClick={() => {
              setForm({ status: "submitted" });
              setModal(tab === "jobs" ? "job" : "application");
            }}
          >
            <Plus size={17} /> {tab === "jobs" ? "添加岗位" : "记录投递"}
          </button>}
        </div>
        {["console","scans","issues"].includes(tab) && <Operations view={tab} api={api} jobs={jobs} library={library} visit={setTab} openQueue={status=>setTab("workflow","",status)} openRun={id=>setTab("workflow",id)} />}
        {library&&(libraryOpened||tab==="library")&&<div hidden={tab!=="library"}><Library embedded/></div>}
        {tab==="library"&&!library&&<a className="secondary" href="/local-library">打开本机资料库</a>}
        {tab==="imports"&&(library?<Imports api={api} onSaved={()=>void reload()} visit={setTab}/>:<p>数据导入需要本机工作台。</p>)}
        {tab === "workflow" && <Workflow key={runId+":"+queueStatus} initialStatus={queueStatus} api={api} jobs={jobs} initialRun={runId} openLibrary={()=>setTab("library")} openApplication={id=>void open({id})}/>}
        {tab === "overview" && (
          <>
            <section className="stats">
              {[
                ["全部投递", apps.length, "", "机会正在路上"],
                [
                  "推进中",
                  counts.screening + counts.assessment + counts.interview,
                  "active",
                  "筛选、测评与面试阶段",
                ],
                ["已获 Offer", counts.offer, "offer", "每一份努力都有回响"],
                ["核查任务", checks.length, "unknown", "查看全部核查任务"],
              ].map(([label, value, s, sub], i) => (
                <button
                  className={"stat stat-" + i}
                  key={label}
                  onClick={() =>
                    s === "unknown" ? setTab("checks") : go(String(s))
                  }
                >
                  <span>
                    {label}
                    <ArrowUpRight size={17} />
                  </span>
                  <strong>
                    {value}
                    <small>{i === 2 ? "份" : "个"}</small>
                  </strong>
                  <p>{sub}</p>
                </button>
              ))}
            </section>
            <section className="panel trend-panel">
              <div className="panel-head">
                <h2>
                  投递节奏 <span className="subtle">最近 30 天</span>
                </h2>
                <span>以已知投递时间统计</span>
              </div>
              <div className="trend-chart">
                {trend.map((point: Row) => (
                  <button
                    type="button"
                    onClick={() => go("date:" + point.date)}
                    aria-label={`${point.date}，${point.count} 份投递，查看记录`}
                    className="trend-day"
                    key={point.date}
                    title={`${point.date} · ${point.count} 份投递`}
                  >
                    <b>{point.count || ""}</b>
                    <div>
                      <i
                        style={{
                          height: `${point.count ? Math.max(8, (point.count / trendMaximum) * 80) : 2}px`,
                        }}
                      />
                    </div>
                    <span>{point.date?.slice(5)}</span>
                  </button>
                ))}
                {!trend.length && (
                  <div className="trend-placeholder">
                    最近 30 天暂无已知投递日期的记录。
                  </div>
                )}
              </div>
            </section>
            <section className="quality-stats">
              {[
                ["已收集岗位", dash.jobs ?? jobs.length, "jobs"],
                ["已核实投递", dash.verified ?? 0, "verified"],
                [
                  "待核实投递",
                  dash.pending_verification ?? counts.unknown,
                  "unknown",
                ],
                ["到期申请", dash.applications_due ?? 0, "due"],
                ["曾进入面试", dash.interview_ever ?? 0, "interview_ever"],
                [
                  "投递日期未知",
                  dash.unknown_applied_date ?? 0,
                  "unknown_date",
                ],
              ].map(([l, n, f]) => (
                <button
                  key={l}
                  onClick={() =>
                    f === "jobs" ? setTab("jobs") : go(String(f))
                  }
                >
                  <span>{l}</span>
                  <strong>{n}</strong>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </section>
            <div className="overview-grid">
              <section className="panel">
                <div className="panel-head">
                  <h2>投递阶段分布</h2>
                  <span>全部记录</span>
                </div>
                <div className="stage-chart">
                  {Object.entries(statuses).map(([s, label]) => (
                    <button key={s} onClick={() => go(s)}>
                      <span>{label}</span>
                      <div className="track">
                        <i
                          className={s}
                          style={{
                            width: `${apps.length ? Math.max((counts[s] / apps.length) * 100, counts[s] ? 3 : 0) : 0}%`,
                          }}
                        />
                      </div>
                      <b>{counts[s]}</b>
                    </button>
                  ))}
                </div>
                <div className="panel-foot">
                  点击阶段，查看对应投递记录 <ArrowUpRight size={14} />
                </div>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2>最近动态</h2>
                  <button onClick={() => setTab("applications")}>
                    查看全部 <ArrowUpRight size={14} />
                  </button>
                </div>
                <div className="activity">
                  {(dash.recent_events || [])
                    .slice(0, 5)
                    .map((e: Row, i: number) => (
                      <button
                        key={e.id || i}
                        onClick={() =>
                          e.application_id &&
                          void open({ id: e.application_id })
                        }
                      >
                        <span className="activity-dot" />
                        <div>
                          <strong>
                            {e.company ||
                              e.job?.company ||
                              statuses[e.status] ||
                              "进度已更新"}
                          </strong>
                          <p>
                            {e.title || e.note || statuses[e.status] || e.kind}
                          </p>
                        </div>
                        <time>
                          {date(e.occurred_at || e.recorded_at || e.created_at)}
                        </time>
                      </button>
                    ))}
                  {!(dash.recent_events || []).length && (
                    <Empty
                      text="还没有动态"
                      sub="记录第一份投递，开启新的旅程。"
                    />
                  )}
                </div>
              </section>
            </div>
            <section className="panel">
              <div className="panel-head">
                <h2>
                  近期投递 <span className="subtle">{apps.length} 份记录</span>
                </h2>
                <button onClick={() => setTab("applications")}>
                  全部投递 <ArrowUpRight size={14} />
                </button>
              </div>
              <ApplicationTable
                rows={apps.slice(0, 5)}
                jobOf={jobOf}
                open={open}
              />
            </section>
          </>
        )}
        {tab === "applications" && (
          <section className="panel">
            <div className="toolbar">
              <div className="search">
                <Search size={17} />
                <input
                  placeholder="搜索公司、岗位…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">全部阶段</option>
                {filter.startsWith("date:") && (
                  <option value={filter}>{filter.slice(5)} · 上海时间</option>
                )}
                <option value="active">推进中（筛选 / 测评 / 面试）</option>
                <option value="verified">已核实投递</option>
                <option value="unknown_date">投递日期未知</option>
                <option value="due">到期申请</option>
                <option value="interview_ever">曾进入面试</option>
                {Object.entries(statuses).map(([s, l]) => (
                  <option key={s} value={s}>
                    {l}
                  </option>
                ))}
              </select>
              <select
                aria-label="来源筛选"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="">全部来源</option>
                {[...new Set(jobs.map((j) => j.source).filter(Boolean))].map(
                  (v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ),
                )}
              </select>
              {filter.startsWith("date:") && (
                <button className="secondary" onClick={() => setFilter("")}>
                  清除日期筛选 <X size={12} />
                </button>
              )}
              <span className="subtle">{visible.length} 份投递</span>
            </div>
            <ApplicationTable rows={visible} jobOf={jobOf} open={open} />
          </section>
        )}
        {tab === "jobs" && (
          <>
            <div className="toolbar job-toolbar">
              <div className="search">
                <Search size={17} />
                <input
                  placeholder="搜索公司、岗位、城市…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select
                aria-label="来源筛选"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="">全部来源</option>
                {[...new Set(jobs.map((j) => j.source).filter(Boolean))].map(
                  (v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ),
                )}
              </select>
              <select
                aria-label="岗位投递状态"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">全部投递状态</option>
                <option value="unapplied">已收集，尚无投递记录</option>
                {Object.entries(statuses).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <span className="subtle">{jobVisible.length} 个岗位</span>
            </div>
            <div className="job-grid">
              {jobVisible.map((j) => (
                <article className="job-card" key={j.id}>
                  <div className="company-icon">
                    {j.company?.slice(0, 1) || "职"}
                  </div>
                  <span className="subtle">{j.company}</span>
                  <button className="job-title" onClick={() => setJobDetail(j)}>
                    <h2>{j.title}</h2>
                  </button>
                  <p>{j.location || "地点待补充"}</p>
                  {j.description && (
                    <p className="description">{j.description}</p>
                  )}
                  <button
                    className="text-button job-detail-link"
                    onClick={() => setJobDetail(j)}
                  >
                    岗位详情与来源 <ArrowUpRight size={12} />
                  </button>
                  <div className="job-actions">
                    {j.url && (
                      <a href={j.url} target="_blank" rel="noreferrer">
                        招聘页面 <ExternalLink size={14} />
                      </a>
                    )}
                    <button
                      onClick={() => {
                        setForm({ job_id: j.id, status: "submitted" });
                        setModal("application");
                      }}
                    >
                      记录投递 <Plus size={15} />
                    </button>
                  </div>
                </article>
              ))}
            </div>
            {!jobVisible.length && (
              <Empty
                text="把下一个机会加入岗位库"
                sub="添加目标岗位，集中管理招聘链接与岗位信息。"
              />
            )}
          </>
        )}
        {tab === "checks" && (
          <section className="panel">
            <div className="panel-head">
              <h2>进度核查</h2>
              <button disabled={busy} onClick={() => void reload()}>
                <RefreshCw size={15} className={busy ? "spin" : ""} />
                刷新
              </button>
            </div>
            <div className="check-list">
              {checks.map((c) => (
                <div className="check-row" key={c.id}>
                  <div className={"check-icon " + c.state}>
                    <Clock size={20} />
                  </div>
                  <div>
                    <strong>
                      {apps.find((a) => a.id === c.application_id)?.job?.company || "申请进度核查"}
                    </strong>
                    <p>
                      {apps.find((a) => a.id === c.application_id)?.job?.title || `申请 #${c.application_id}`}
                    </p>
                    {c.result?.note && <p>{c.result.note}</p>}
                    {c.last_error && (
                      <p className="error-text">{c.last_error}</p>
                    )}
                  </div>
                  <div className="check-meta">
                    <span>
                      {(
                        {
                          queued: "排队中",
                          pending: "待执行",
                          retry: "等待重试",
                          dispatched: "已派发",
                          running: "核查中",
                          succeeded: "已完成",
                          cancelled: "已取消",
                          completed: "已完成",
                          needs_human: "需人工核实",
                          failed: "失败",
                        } as Row
                      )[c.state] || c.state}
                    </span>
                    <small>{date(c.created_at)}</small>
                  </div>
                  {["failed", "needs_human"].includes(c.state) && (
                    <button
                      className="secondary"
                      onClick={() =>
                        void mutate(
                          () => api(`/checks/${c.id}/retry`, "POST", {}),
                          "已重新加入核查队列",
                        )
                      }
                    >
                      重试
                    </button>
                  )}
                </div>
              ))}
              {!checks.length && (
                <Empty
                  text="核查队列为空"
                  sub="在投递详情中发起核查，确认最新进展。"
                />
              )}
            </div>
          </section>
        )}
        <footer>
          TrackJob <span>记录机会，专注前行。</span>
          <button
            onClick={() => {
              setModal("token");
              setForm({});
            }}
          >
            <KeyRound size={13} />
            访问令牌
          </button>
        </footer>
      </main>
      {detail && (
        <div className="overlay" onClick={() => setDetail(null)}>
          <section className="drawer" onClick={(e) => e.stopPropagation()}>
            <button
              className="close"
              onClick={() => setDetail(null)}
              aria-label="关闭详情"
            >
              <X />
            </button>
            <h1>{jobOf(detail).company || "投递详情"}</h1>
            <h2>{jobOf(detail).title}</h2>
            <Badge status={detail.status} />
            <div className="detail-facts">
              <span>
                投递时间
                <b>
                  {(!detail.applied_at && detail.official_day) || date(
                    detail.applied_at,
                    detail.events?.find(
                      (e: Row) => e.evidence?.applied_at_precision,
                    )?.evidence?.applied_at_precision,
                  )}
                </b>
              </span>
              <span>
                最近更新<b>{date(detail.updated_at)}</b>
              </span>
            </div>
            <div className="drawer-actions">
              <button
                className="primary"
                onClick={() => {
                  setForm({ status: detail.status });
                  setModal("progress");
                }}
              >
                <Plus size={16} />
                手动更改状态
              </button>
              <button
                className="secondary"
                onClick={() =>
                  void mutate(
                    () => api(`/applications/${detail.id}/check`, "POST", {}),
                    "已加入核查队列",
                  )
                }
              >
                <RefreshCw size={15} />
                立即核查
              </button>
            </div>
            {detail.needs_human && (
              <div className="banner error">
                此申请需要人工核实，请补充官网证据或手动更新进度。
              </div>
            )}
            <button
              className="text-button"
              onClick={() => {
                setForm({ next_check_at: "" });
                setModal("schedule");
              }}
            >
              调整下次核查时间 · {date(detail.next_check_at)}
            </button>
            <h3 style={{ marginTop: 24 }}>进度时间线</h3>
            <div className="timeline">
              {(detail.events || []).map((ev: Row) => (
                <article key={ev.id}>
                  <span className="timeline-dot" />
                  <time>
                    {ev.occurred_at ? "发生于 " : "记录于 "}
                    {date(ev.occurred_at || ev.recorded_at || ev.created_at)}
                  </time>
                  <strong>
                    {statuses[ev.status] || ev.kind || "记录更新"}
                  </strong>
                  {ev.note && <p>{ev.note}</p>}
                  {ev.superseded && <small>已被后续记录更正</small>}
                  {ev.corrects_event_id && (
                    <small>更正记录 #{ev.corrects_event_id}</small>
                  )}
                  {ev.evidence && (
                    <div className="evidence">
                      {ev.evidence.proof_id && <a href={"/api/v1/workflow/evidence/"+ev.evidence.proof_id} target="_blank" rel="noreferrer">查看回执截图</a>}
                      <span>{ev.actor === "user" ? "手动更新" : "核实证据"}{ev.evidence.kind && ev.evidence.kind !== "manual" ? " · " + ev.evidence.kind : ""}</span>
                      {ev.evidence.url && <p>{ev.evidence.content}</p>}
                      {ev.evidence.source && (
                        <p>
                          {typeof ev.evidence.source === "string"
                            ? ev.evidence.source
                            : JSON.stringify(ev.evidence.source)}
                        </p>
                      )}
                      {ev.evidence.references && (
                        <p>{JSON.stringify(ev.evidence.references)}</p>
                      )}
                      {ev.evidence.url ||
                      String(ev.evidence.content || "").startsWith(
                        "https://",
                      ) ? (
                        <a
                          href={ev.evidence.url || ev.evidence.content}
                          target="_blank"
                          rel="noreferrer"
                        >
                          打开证据 <ExternalLink size={12} />
                        </a>
                      ) : (
                        <p>{ev.evidence.content}</p>
                      )}
                    </div>
                  )}
                  <button
                    className="text-button"
                    onClick={() => {
                      setForm({ status: ev.status, corrects_event_id: ev.id });
                      setModal("progress");
                    }}
                  >
                    更正此记录
                  </button>
                </article>
              ))}
              {!(detail.events || []).length && (
                <Empty text="暂无进度记录" sub="添加带有证据的进度更新。" />
              )}
            </div>
          </section>
        </div>
      )}
      {jobDetail && (
        <div className="overlay" onClick={() => setJobDetail(null)}>
          <section className="drawer" onClick={(e) => e.stopPropagation()}>
            <button
              className="close"
              aria-label="关闭岗位详情"
              onClick={() => setJobDetail(null)}
            >
              <X />
            </button>
            <h1>{jobDetail.company}</h1>
            <h2>{jobDetail.title}</h2>
            <p className="muted">
              {jobDetail.location || "地点未知"} · 来源：
              {jobDetail.source || "未注明"}
            </p>
            <div className="job-description">
              {jobDetail.description || "暂无岗位描述"}
            </div>
            {jobDetail.url && (
              <a
                className="secondary"
                href={jobDetail.url}
                target="_blank"
                rel="noreferrer"
              >
                打开招聘页面 <ExternalLink size={14} />
              </a>
            )}
            <h3 style={{ marginTop: 30 }}>来源与采集记录</h3>
            <p className="form-help">
              最近采集：{date(jobDetail.last_seen_at)}
            </p>
            <div className="provenance">
              {JSON.stringify(jobDetail.data || {}, null, 2)}
            </div>
            {(jobDetail.data?.screenshots || []).map((url: string) => (
              <a key={url} href={url} target="_blank" rel="noreferrer">
                <img className="evidence-image" src={url} alt="岗位来源截图" />
              </a>
            ))}
          </section>
        </div>
      )}
      {modal && (
        <div className="overlay modal-overlay" onClick={() => setModal("")}>
          <section className="modal" onClick={(e) => e.stopPropagation()}>
            <button
              className="close"
              onClick={() => setModal("")}
              aria-label="关闭表单"
            >
              <X />
            </button>
            <h2>
              {
                (
                  {
                    job: "添加岗位",
                    application: "记录投递",
                    progress: form.corrects_event_id
                      ? "更正进度记录"
                      : "更新投递进度",
                    token: "创建访问令牌",
                    schedule: "调整核查时间",
                  } as Row
                )[modal]
              }
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (modal === "job")
                  void mutate(
                    () => api("/jobs", "POST", { jobs: [form] }),
                    "岗位已保存",
                  );
                if (modal === "application")
                  void mutate(
                    () =>
                      api("/applications", "POST", {
                        job_id: form.job_id,
                        status: form.status,
                        applied_at: form.applied_at
                          ? new Date(form.applied_at + "+08:00").toISOString()
                          : undefined,
                        evidence: form.content
                          ? { kind: form.kind || "note", content: form.content }
                          : undefined,
                      }),
                    "投递记录已保存",
                  );
                if (modal === "progress")
                  void mutate(
                    () =>
                      api(`/applications/${detail?.id}/progress`, "POST", {
                        status: form.status,
                        note: form.note,
                        corrects_event_id: form.corrects_event_id,
                        evidence: form.content
                          ? { kind: form.kind || "note", content: form.content }
                          : undefined,
                      }),
                    "进度记录已保存",
                  );
                if (modal === "schedule")
                  void mutate(
                    () =>
                      api(`/applications/${detail?.id}`, "PATCH", {
                        next_check_at: form.next_check_at
                          ? new Date(
                              form.next_check_at + "+08:00",
                            ).toISOString()
                          : null,
                      }),
                    "核查时间已更新",
                  );
                if (modal === "token")
                  void mutate(async () => {
                    const d = await api("/tokens", "POST", { name: form.name });
                    window.prompt(
                      "请立即复制令牌（仅显示一次）",
                      d.token || d.access_token || JSON.stringify(d),
                    );
                  }, "令牌已创建");
              }}
            >
              {modal === "job" && (
                <>
                  {input("company", "公司", true)}
                  {input("title", "岗位名称", true)}
                  {input("location", "工作地点")}
                  {input("source", "来源（例如官网、招聘平台）")}
                  {input("url", "招聘链接", false, "url")}
                  <label>
                    岗位说明
                    <textarea
                      value={form.description || ""}
                      onChange={(e) =>
                        setForm({ ...form, description: e.target.value })
                      }
                    />
                  </label>
                </>
              )}
              {modal === "application" && (
                <>
                  <label>
                    目标岗位
                    <select
                      required
                      value={form.job_id || ""}
                      onChange={(e) =>
                        setForm({ ...form, job_id: e.target.value })
                      }
                    >
                      <option value="">请选择岗位</option>
                      {jobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.company} · {j.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!jobs.length && (
                    <p className="error-text">请先在岗位库中添加岗位。</p>
                  )}
                  {input(
                    "applied_at",
                    "投递时间（上海时间，可留空）",
                    false,
                    "datetime-local",
                  )}
                </>
              )}
              {["application", "progress"].includes(modal) && (
                <>
                  <label>
                    当前状态
                    <select
                      value={form.status || "submitted"}
                      onChange={(e) =>
                        setForm({ ...form, status: e.target.value })
                      }
                    >
                      {Object.entries(statuses).map(([s, l]) => (
                        <option key={s} value={s}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </label>
                  {modal === "progress" && (
                    <label>
                      更新说明
                      <textarea
                        value={form.note || ""}
                        onChange={(e) =>
                          setForm({ ...form, note: e.target.value })
                        }
                        placeholder="记录进展或更正原因"
                      />
                    </label>
                  )}
                  <label>
                    证据类型
                    <select
                      value={form.kind || "note"}
                      onChange={(e) =>
                        setForm({ ...form, kind: e.target.value })
                      }
                    >
                      <option value="note">文字说明</option>
                      <option value="receipt">投递回执</option>
                      <option value="url">官网链接</option>
                      <option value="screenshot">截图地址</option>
                    </select>
                  </label>
                  <label>
                    {modal === "progress" ? "补充证据（可选）" : "证据内容"}
                    <textarea
                      required={modal === "application" && form.status !== "unknown"}
                      value={form.content || ""}
                      onChange={(e) =>
                        setForm({ ...form, content: e.target.value })
                      }
                      placeholder="粘贴回执、链接或核实说明"
                    />
                  </label>
                  <p className="form-help">
                    {modal === "progress" ? "保存后将在时间线中记录为手动更新。" : "请填写投递依据。"}
                  </p>
                </>
              )}
              {modal === "schedule" && (
                <>
                  {input(
                    "next_check_at",
                    "下次核查时间（上海时间）",
                    false,
                    "datetime-local",
                  )}
                  <p className="form-help">留空将取消计划核查。</p>
                </>
              )}
              {modal === "token" && input("name", "令牌名称", true)}
              {error && <div className="error">{error}</div>}
              <div className="form-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setModal("")}
                >
                  取消
                </button>
                <button className="primary" disabled={busy}>
                  {busy ? "保存中…" : "保存记录"}
                  <Check size={16} />
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
