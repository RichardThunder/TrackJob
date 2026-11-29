import React, { useEffect, useState, useRef } from "react";
import { BrowserPreview } from "./BrowserPreview";
import "./workflow.css";

type Row = Record<string, any>;
type Api = (path: string, method?: string, body?: unknown) => Promise<any>;

const labels: Record<string, string> = {
  queued: "排队中",
  filling: "填写中",
  ready: "待提交",
  verifying: "结果待核实",
  verified: "已核实",
  needs_user: "待本人处理",
  mail_sent: "邮件已发送",
  closed: "已关闭",
};

export function Workflow({
  api,
  jobs,
  openApplication,
  initialRun,
  initialStatus,
  openLibrary,
}: {
  api: Api;
  jobs: Row[];
  openApplication: (id: string) => void;
  initialRun?: string;
  initialStatus?: string;
  openLibrary: () => void;
}) {
  const [data, setData] = useState<Row>({
    profiles: [],
    matches: [],
    grants: [],
    runs: [],
  });
  const [profile, setProfile] = useState(""),
    [job, setJob] = useState(""),
    [allowedJobs, setAllowedJobs] = useState<string[]>([]),
    [candidateCompany, setCandidateCompany] = useState(""),
    [slots, setSlots] = useState(1),
    [loaded, setLoaded] = useState(false),
    [grant, setGrant] = useState(""),
    [mode, setMode] = useState("selected"),
    [channel, setChannel] = useState("web"),
    [cities, setCities] = useState("深圳,上海,杭州,广州,合肥"),
    [terms, setTerms] = useState("Agent,后端,全栈"),
    [excluded, setExcluded] = useState(""),
    [status, setStatus] = useState(initialStatus || ""),
    [kind, setKind] = useState("实习"),
    [limit, setLimit] = useState(1),
    [account, setAccount] = useState("个人账号"),
    [days, setDays] = useState(7);

  const [detail, setDetail] = useState<Row | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<string[]>([]);

  const [browserPanelRun, setBrowserPanelRun] = useState<string | null>(null);
  const activeDetailIdRef = useRef<string | null>(null);
  const reqSeqRef = useRef(0);
  const detailSeq = useRef(0);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement | null>(null);

  async function load() {
    const currentSeq = ++reqSeqRef.current;
    const keys = ["profiles", "matches", "grants", "runs"];
    const values = await Promise.all(keys.map((k) => api("/workflow/" + k)));
    if (currentSeq === reqSeqRef.current) {
      setData(Object.fromEntries(keys.map((k, i) => [k, values[i]])));
      setLoaded(true);
    }
  }

  useEffect(() => {
    let alive = true;
    async function refresh() {
      try {
        if (alive) await load();
      } catch (e) {
        if (alive) setError(String(e));
      }
    }
    void refresh();
    const t = setInterval(refresh, 6000);
    return () => {
      alive = false;
      ++reqSeqRef.current;
      ++detailSeq.current;
      clearInterval(t);
    };
  }, []);

  async function readDetail(id: string) {
    const sequence = ++detailSeq.current;
    try {
      const fresh = await api("/workflow/runs/" + id);
      if (sequence === detailSeq.current && activeDetailIdRef.current === id) {
        setDetail(fresh);
      }
    } catch (e) {
      if (sequence === detailSeq.current && activeDetailIdRef.current === id) {
        setError(String(e));
      }
    }
  }

  useEffect(() => {
    if (!detail?.id) return;
    detailHeadingRef.current?.focus();
    const timer = setInterval(() => {
      if (activeDetailIdRef.current === detail.id) void readDetail(detail.id);
    }, 6000);
    return () => clearInterval(timer);
  }, [detail?.id]);

  const safe = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const split = (s: string) =>
    s
      .split(/[,，]/)
      .map((i) => i.trim())
      .filter(Boolean);

  const p = data.profiles.find((x: Row) => x.id === profile),
    g = data.grants.find((x: Row) => x.id === grant);
  const [tab, setTab] = useState("queue");
  const [updateProfile, setUpdateProfile] = useState(""),
    [absentReason, setAbsentReason] = useState("");
  const runs: Row[] = data.runs;

  const filteredRuns = runs.filter((r) => {
    if (!status) return true;
    if (status === "pending_exec") {
      return ["queued", "filling", "ready"].includes(r.state);
    }
    return r.state === status;
  });

  const byJob = new Map(jobs.map((j) => [j.id, j]));
  const candidates: Row[] = data.matches.filter(
    (m: Row) =>
      !candidateCompany || byJob.get(m.job_id)?.company === candidateCompany,
  );
  const shortlist = candidateCompany
    ? [
        ...new Map(
          candidates
            .filter((m) => m.summary.eligible)
            .map((m) => [m.job_id, m]),
        ).values(),
      ].slice(0, 5 * slots)
    : candidates;

  const evidence = detail?.history
    ?.filter(
      (e: Row) =>
        e.action === "browser_context" && e.details.selected_materials,
    )
    .at(-1)?.details;

  const attached = (ids?: string[]) =>
    ids === undefined
      ? "待核实"
      : ids.length
        ? ids
            .map((id) =>
              id === "online_profile" ? "在线简历" : id.slice(0, 12),
            )
            .join("、")
        : "未显示已知附件";

  const openDetail = (runId: string, triggerEl: HTMLElement | null) => {
    lastTriggerRef.current = triggerEl;
    activeDetailIdRef.current = runId;
    setError("");
    setUpdateProfile("");
    setAbsentReason("");
    void readDetail(runId);
  };

  useEffect(() => {
    if (initialRun) openDetail(initialRun, null);
  }, [initialRun]);

  const closeDetail = () => {
    activeDetailIdRef.current = null;
    ++detailSeq.current;
    setDetail(null);
    lastTriggerRef.current?.focus();
  };

  function filterByStatus(nextStatus: string) {
    activeDetailIdRef.current = null;
    ++detailSeq.current;
    setDetail(null);
    setStatus(nextStatus);
  }

  const filterSummary = [
    {
      key: "pending_exec",
      label: "待执行",
      count: runs.filter((x) =>
        ["queued", "filling", "ready"].includes(x.state),
      ).length,
    },
    {
      key: "needs_user",
      label: "待本人处理",
      count: runs.filter((x) => x.state === "needs_user").length,
    },
    {
      key: "verifying",
      label: "待核实",
      count: runs.filter((x) => x.state === "verifying").length,
    },
    {
      key: "verified",
      label: "已核实",
      count: runs.filter((x) => x.state === "verified").length,
    },
  ];

  const currentFilterLabel =
    status === ""
      ? "全部状态"
      : status === "pending_exec"
        ? "待执行"
        : labels[status] || status;

  return (
    <section className="wf">
      <div className="wf-tabs" role="group" aria-label="工作流导航">
        {[
          ["queue", "执行队列"],
          ["candidates", "岗位匹配"],
          ["policy", "授权与资料"],
        ].map(([id, label]) => (
          <button
            aria-pressed={id === tab}
            className={id === tab ? "active" : ""}
            key={id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="wf-error">
          {error}
        </p>
      )}
      {tab === "queue" && (
        <>
          <div className="wf-stats" role="region" aria-label="队列状态摘要">
            {filterSummary.map(({ key, label, count }) => {
              const isActive = status === key;
              return (
                <button
                  type="button"
                  key={key}
                  className={`wf-stat-btn ${isActive ? "active" : ""}`}
                  aria-pressed={isActive}
                  aria-label={`${label}，${loaded ? count : "正在加载"}项，点击${isActive ? "取消筛选" : "筛选此状态"}`}
                  onClick={() => filterByStatus(isActive ? "" : key)}
                >
                  <small>{label}</small>
                  <strong>{loaded ? count : "…"}</strong>
                  {isActive && (
                    <span className="wf-stat-active-indicator">已选筛选</span>
                  )}
                </button>
              );
            })}
          </div>

          <article className="wf-queue-article">
            <div className="wf-queue-header">
              <h2>投递任务</h2>
              <div className="wf-filter-controls">
                <label className="wf-filter-select-label">
                  执行状态
                  <select
                    value={status}
                    onChange={(e) => filterByStatus(e.target.value)}
                    aria-label="按执行状态筛选"
                  >
                    <option value="">全部状态</option>
                    <option value="pending_exec">
                      待执行（排队/填写/待提交）
                    </option>
                    {Object.entries(labels).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="wf-filter-status-bar" aria-live="polite">
              <span className="wf-filter-badge-text">
                当前筛选：<strong>{currentFilterLabel}</strong>
                {loaded && (
                  <span className="wf-count-text">
                    （显示 {filteredRuns.length} / 共 {runs.length} 项）
                  </span>
                )}
              </span>
              {status && (
                <button
                  type="button"
                  className="secondary wf-clear-btn"
                  onClick={() => filterByStatus("")}
                >
                  清除筛选
                </button>
              )}
            </div>

            {/* 三种空态区分展示 */}
            {!loaded && (
              <div className="wf-empty-state" role="status">
                <strong>正在载入队列任务…</strong>
                <p>正在同步工作流任务与检查点信息，请稍候。</p>
              </div>
            )}

            {loaded && runs.length === 0 && (
              <div className="wf-empty-state empty-queue">
                <strong>执行队列暂无任何任务</strong>
                <p>在「授权与资料」中选择岗位和简历，建立第一份任务。</p>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setTab("policy")}
                >
                  去创建投递任务
                </button>
              </div>
            )}

            {loaded && runs.length > 0 && filteredRuns.length === 0 && (
              <div className="wf-empty-state no-match">
                <strong>本次筛选无匹配任务</strong>
                <p>在「{currentFilterLabel}」状态下未找到任何投递任务。</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => filterByStatus("")}
                >
                  查看全部任务
                </button>
              </div>
            )}

            {loaded && filteredRuns.length > 0 && (
              <div
                className="wf-runs-list"
                role="list"
                aria-label="投递任务列表"
              >
                {filteredRuns.map((r) => {
                  const jobInfo = byJob.get(r.job_id);
                  const isSelected = detail?.id === r.id;
                  const isNeedsUser = r.state === "needs_user";
                  return (
                    <div
                      className={`wf-row ${isSelected ? "selected" : ""} ${isNeedsUser ? "highlight-needs-user" : ""}`}
                      key={r.id}
                      role="listitem"
                    >
                      <div className="wf-row-main">
                        <strong className="wf-row-title">
                          {r.company} · {jobInfo?.title || r.job_id}
                        </strong>
                        <div className="wf-row-tags">
                          <span className={`wf-status-tag ${r.state}`}>
                            {labels[r.state] || r.state}
                          </span>
                          {r.note && (
                            <span className="wf-row-note">{r.note}</span>
                          )}
                        </div>
                      </div>
                      <button
                        className="secondary wf-view-btn"
                        aria-expanded={isSelected}
                        aria-label={`查看 ${r.company} ${jobInfo?.title || ""} 任务进度`}
                        onClick={(e) => openDetail(r.id, e.currentTarget)}
                      >
                        {isSelected ? "正在查看" : "查看进度"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </article>

          {detail && (
            <article
              className="wf-detail-article"
              role="region"
              aria-label="任务详情"
            >
              <div className="wf-detail-header">
                <button
                  type="button"
                  className="secondary wf-back-top-btn"
                  onClick={closeDetail}
                  aria-label="返回任务列表"
                >
                  ← 返回任务列表
                </button>
                <h2
                  tabIndex={-1}
                  ref={detailHeadingRef}
                  className="wf-detail-title"
                >
                  {detail.job?.title || detail.job_id} ·{" "}
                  <span className={`wf-status-tag ${detail.state}`}>
                    {labels[detail.state] || detail.state}
                  </span>
                </h2>
              </div>

              <div className="wf-detail-meta">
                <span>
                  工作空间：<strong>{detail.workspace || "尚未打开"}</strong>
                </span>
                <span>
                  资料版本：
                  <code>
                    {detail.profile ? detail.profile.slice(0, 12) : "未关联"}
                  </code>
                </span>
              </div>

              {String(detail.workspace || "").startsWith("preview:") && (
                <button
                  type="button"
                  className="secondary"
                  aria-expanded={browserPanelRun === detail.id}
                  onClick={() => setBrowserPanelRun(browserPanelRun === detail.id ? null : detail.id)}
                >
                  {browserPanelRun === detail.id ? "关闭浏览器预览" : "查看浏览器预览"}
                </button>
              )}
              <div className={browserPanelRun === detail.id ? "wf-detail-preview-layout" : undefined}>
                <div>
              {/* 待本人处理的暂停原因与核查要点 */}
              {(detail.state === "needs_user" || detail.note) && (
                <div
                  className={`wf-callout ${detail.state === "needs_user" ? "wf-callout-warning" : "wf-callout-info"}`}
                  role="alert"
                >
                  <strong>
                    {detail.state === "needs_user"
                      ? "待处理原因："
                      : "任务说明："}
                  </strong>
                  <p>{detail.note || "任务已暂停，等待人工核实与更正。"}</p>
                </div>
              )}

              {/* 区块检查点：块标识、保存状态、核实字段数和下一步信息 */}
              <div className="wf-blocks-section">
                <h3>招聘表单检查点</h3>
                <div className="wf-blocks-grid">
                  {detail.blocks?.map((b: Row) => {
                    const isVerified = b.snapshot?.save_state === "verified";
                    return (
                      <div className="wf-block-card" key={b.id || b.entry}>
                        <div className="wf-block-card-head">
                          <strong className="wf-block-entry">{b.entry}</strong>
                          <span
                            className={`wf-block-badge ${isVerified ? "verified" : "pending"}`}
                          >
                            {isVerified ? "已确认保存" : "保存待核实"}
                          </span>
                        </div>
                        <div className="wf-block-card-body">
                          <p>
                            已核对字段：
                            <strong>{b.snapshot?.verified_fields ?? 0}</strong>{" "}
                            项
                          </p>
                          {b.snapshot?.next_action && (
                            <p className="wf-block-next-action">
                              下一步：<span>{b.snapshot.next_action}</span>
                            </p>
                          )}
                          {b.snapshot?.workspace && (
                            <p className="wf-block-workspace">
                              工作空间：<small>{b.snapshot.workspace}</small>
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {(!detail.blocks || detail.blocks.length === 0) && (
                    <p className="wf-subtle">当前任务暂无区块检查点记录。</p>
                  )}
                </div>
              </div>

              {detail.channel === "web" && (
                <div className="wf-evidence-box">
                  <p>
                    <strong>账号中可核实的附件：</strong>{" "}
                    {attached(evidence?.account_materials)}
                  </p>
                  <p>
                    <strong>申请页已选附件：</strong>{" "}
                    {attached(evidence?.selected_materials)}
                  </p>
                </div>
              )}

              {detail.result && (
                <div className="wf-result-box">
                  <p>
                    <strong>实际材料：</strong>{" "}
                    {detail.result.delivered_materials?.length
                      ? attached(detail.result.delivered_materials)
                      : "未知"}
                  </p>
                  <p>
                    <strong>官方时间：</strong>{" "}
                    {detail.result.official_time ||
                      detail.result.official_date ||
                      "官方时间未显示"}
                  </p>
                </div>
              )}

              {detail.result?.proof_id && (
                <p className="wf-proof-link">
                  <a
                    href={"/api/v1/workflow/evidence/" + detail.result.proof_id}
                    target="_blank"
                    rel="noreferrer"
                  >
                    查看官方回执截图 ↗
                  </a>
                </p>
              )}

              {detail.state === "needs_user" && (
                <div className="wf-resume-box">
                  <label>
                    恢复使用的资料版本
                    <select
                      value={updateProfile}
                      onChange={(e) => setUpdateProfile(e.target.value)}
                    >
                      <option value="">沿用任务版本</option>
                      {data.profiles
                        .filter((p: Row) =>
                          detail.materials?.every((m: string) =>
                            p.materials?.includes(m),
                          ),
                        )
                        .map((p: Row) => (
                          <option value={p.id} key={p.id}>
                            {p.id.slice(0, 12)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <p className="wf-resume-tip">
                    可在核实或更新资料版本后点击「继续处理」，执行器将从断点续填。
                  </p>
                </div>
              )}

              {detail.state === "verifying" && !detail.owner && (
                <details className="wf-details-box">
                  <summary>已从官网核实未提交</summary>
                  <label>
                    已停止旧执行器并核对官网，请记录依据
                    <input
                      value={absentReason}
                      onChange={(e) => setAbsentReason(e.target.value)}
                      placeholder="至少填写4字核查依据"
                    />
                  </label>
                  <button
                    className="secondary"
                    disabled={absentReason.trim().length < 4 || busy}
                    onClick={() =>
                      safe(async () => {
                        await api(
                          "/workflow/runs/" + detail.id + "/confirm-absent",
                          "POST",
                          {
                            attempt_id: detail.attempt,
                            executor_stopped: true,
                            evidence: absentReason,
                          },
                        );
                        await readDetail(detail.id);
                        setAbsentReason("");
                      })
                    }
                  >
                    登记未提交依据
                  </button>
                </details>
              )}

              {detail.history?.some((h:Row)=>["pause","resume"].includes(h.action)) && <details>
                <summary>问题处理记录</summary>{detail.history.filter((h:Row)=>["pause","resume"].includes(h.action)).map((h:Row)=><p key={h.id}>{h.action==="pause"?"暂停":"人工恢复"} · {h.details.reason || "已记录"} · {h.created}</p>)}
              </details>}
              <div className="wf-detail-actions">
                {["needs_user", "verifying", "mail_sent"].includes(
                  detail.state,
                ) && (
                  <button
                    className="primary"
                    disabled={busy || Boolean(detail.owner)}
                    onClick={() =>
                      safe(async () => {
                        await api(
                          "/workflow/runs/" + detail.id + "/resume",
                          "POST",
                          detail.state === "needs_user" && updateProfile
                            ? { profile_version: updateProfile }
                            : {},
                        );
                        await readDetail(detail.id);
                      })
                    }
                  >
                    继续处理
                  </button>
                )}

                {detail.application_id && (
                  <button
                    className="secondary"
                    onClick={() => openApplication(detail.application_id)}
                  >
                    申请时间线
                  </button>
                )}

                <button
                  type="button"
                  className="secondary wf-close-detail-btn"
                  onClick={closeDetail}
                >
                  关闭详情
                </button>
              </div>
                </div>
                {browserPanelRun === detail.id && (
                  <BrowserPreview key={detail.id} api={api} runId={detail.id} />
                )}
              </div>
            </article>
          )}
        </>
      )}

      {tab === "candidates" && (
        <article>
          <h2>候选岗位</h2>
          {!data.matches.length && <p>从本机导入岗位快照后可查看匹配依据。</p>}
          <div className="wf-fields">
            <label>
              招聘公司
              <select
                value={candidateCompany}
                onChange={(e) => setCandidateCompany(e.target.value)}
              >
                <option value="">所有公司</option>
                {[...new Set(jobs.map((j) => j.company))].sort().map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            {candidateCompany && (
              <label>
                官网剩余名额
                <input
                  type="number"
                  min="1"
                  max="500"
                  value={slots}
                  onChange={(e) =>
                    setSlots(Math.max(1, Math.min(500, Number(e.target.value))))
                  }
                />
              </label>
            )}
          </div>
          {candidateCompany && (
            <p>
              按 {slots} 个名额准备 {5 * slots} 个候选，已匹配{" "}
              {shortlist.length} 个。
            </p>
          )}
          {shortlist.map((m: Row) => (
            <div className="wf-row" key={m.id}>
              <div>
                <strong>
                  {jobs.find((j) => j.id === m.job_id)?.title || m.job_id}
                </strong>
                <p>
                  {m.summary.eligible ? "范围内" : "需复核"} ·{" "}
                  {m.summary.basis.join("、")}
                </p>
                <p>{m.summary.gaps.join("、")}</p>
              </div>
              <button
                className="secondary"
                onClick={() => {
                  setJob(m.job_id);
                  setAllowedJobs([m.job_id]);
                  setProfile(m.profile);
                  setSelected([]);
                  setTab("policy");
                }}
              >
                选择
              </button>
            </div>
          ))}
        </article>
      )}
      {tab === "policy" && (
        <>
          <article>
            <h2>投递授权</h2>
            <div className="wf-fields">
              <label>
                任务模式
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="selected">指定岗位</option>
                  <option value="scope">范围内自动投递</option>
                  <option value="search">仅检索</option>
                </select>
              </label>
              <label>
                申请账号
                <input
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                />
              </label>
              <label>
                渠道
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                >
                  <option value="web">官网</option>
                  <option value="email">邮件</option>
                </select>
              </label>
              <label>
                可投数量
                <input
                  type="number"
                  min="1"
                  max="500"
                  value={limit}
                  onChange={(e) => setLimit(+e.target.value)}
                />
              </label>
              <label>
                有效天数
                <input
                  type="number"
                  min="1"
                  value={days}
                  onChange={(e) => setDays(+e.target.value)}
                />
              </label>
            </div>
            {mode === "scope" && (
              <div className="wf-fields">
                <label>
                  城市
                  <input
                    value={cities}
                    onChange={(e) => setCities(e.target.value)}
                  />
                </label>
                <label>
                  岗位关键词
                  <input
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                  />
                </label>
                <label>
                  排除关键词
                  <input
                    value={excluded}
                    onChange={(e) => setExcluded(e.target.value)}
                  />
                </label>
                <label>
                  岗位性质
                  <input
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                  />
                </label>
              </div>
            )}
            {mode === "selected" && (
              <label>
                授权岗位（可多选）
                <select
                  multiple
                  size={Math.min(6, Math.max(2, jobs.length))}
                  value={allowedJobs}
                  onChange={(e) => {
                    const ids = Array.from(
                      e.currentTarget.selectedOptions,
                      (o) => o.value,
                    );
                    setAllowedJobs(ids);
                    if (ids.length && !ids.includes(job)) setJob(ids[0]);
                  }}
                >
                  {jobs.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.company} · {x.title} · {x.location}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="secondary"
              disabled={busy || (!allowedJobs.length && mode === "selected")}
              onClick={() =>
                safe(async () => {
                  const r = await api("/workflow/grants", "POST", {
                    mode,
                    account,
                    job_ids: mode === "selected" ? allowedJobs : [],
                    cities: split(cities),
                    keywords: split(terms),
                    exclude_keywords: split(excluded),
                    kinds: split(kind),
                    channels: [channel],
                    limit,
                    expires: new Date(
                      Date.now() + days * 86400000,
                    ).toISOString(),
                    idempotency_key: crypto.randomUUID(),
                  });
                  setGrant(r.id);
                })
              }
            >
              建立授权
            </button>
            {data.grants.map((x: Row) => (
              <div key={x.id} className="wf-row">
                <span>
                  {x.policy.account} ·{" "}
                  {x.policy.mode === "selected"
                    ? "指定岗位"
                    : x.policy.mode === "scope"
                      ? "范围投递"
                      : "仅检索"}{" "}
                  · {x.allocated}/{x.capacity} ·{" "}
                  {x.revoked ? "已撤销" : x.expires.slice(0, 10)}
                </span>
                {!x.revoked && (
                  <button
                    onClick={() =>
                      safe(async () => {
                        await api(
                          "/workflow/grants/" + x.id + "/revoke",
                          "POST",
                          {},
                        );
                      })
                    }
                  >
                    撤销
                  </button>
                )}
              </div>
            ))}
          </article>
          <article>
            <h2>创建投递任务</h2>
            <label>
              任务岗位
              <select value={job} onChange={(e) => setJob(e.target.value)}>
                <option value="">选择岗位</option>
                {jobs
                  .filter(
                    (x) =>
                      !g ||
                      g.policy.mode !== "selected" ||
                      g.policy.job_ids.includes(x.id),
                  )
                  .map((x) => (
                    <option value={x.id} key={x.id}>
                      {x.company} · {x.title} · {x.location}
                    </option>
                  ))}
              </select>
            </label>
            <div className="wf-fields">
              <label>
                授权
                <select
                  value={grant}
                  onChange={(e) => {
                    const id = e.target.value;
                    setGrant(id);
                    const policy = data.grants.find(
                      (x: Row) => x.id === id,
                    )?.policy;
                    if (
                      policy?.mode === "selected" &&
                      !policy.job_ids.includes(job)
                    )
                      setJob(policy.job_ids[0]);
                  }}
                >
                  <option value="">选择授权</option>
                  {data.grants
                    .filter(
                      (x: Row) => !x.revoked && x.policy.mode !== "search",
                    )
                    .map((x: Row) => (
                      <option key={x.id} value={x.id}>
                        {x.policy.account} · {x.id.slice(0, 8)}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                资料版本
                <select
                  value={profile}
                  onChange={(e) => {
                    setProfile(e.target.value);
                    setSelected([]);
                  }}
                >
                  <option value="">选择本机已发布版本</option>
                  {data.profiles.map((x: Row) => (
                    <option value={x.id} key={x.id}>
                      {x.created.slice(0, 16)} · {x.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {p?.materials
              .filter(
                (id: string) => p.material_info?.[id]?.extension !== "json",
              )
              .map((id: string) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, id]
                          : selected.filter((i) => i !== id),
                      )
                    }
                  />{" "}
                  {(
                    {
                      resume: "简历",
                      transcript: "成绩单",
                      attachment: "附件",
                    } as Record<string, string>
                  )[p.material_info?.[id]?.purpose] || "附件"}{" "}
                  {p.material_info?.[id]?.extension?.toUpperCase()} ·{" "}
                  {id.slice(0, 12)}
                </label>
              ))}
            <button
              className="primary"
              disabled={busy || !job || !g || !p || !selected.length}
              onClick={() =>
                safe(async () => {
                  await api("/workflow/runs", "POST", {
                    grant_id: grant,
                    job_id: job,
                    profile_version: profile,
                    account_ref: g.policy.account,
                    material_ids: selected,
                    channel: g.policy.channels[0],
                    idempotency_key: crypto.randomUUID(),
                  });
                  setTab("queue");
                })
              }
            >
              加入执行队列
            </button>{" "}
            <button className="secondary" onClick={openLibrary}>打开资料库</button>
          </article>
        </>
      )}
    </section>
  );
}
