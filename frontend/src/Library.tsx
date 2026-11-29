import { Login } from "./Login";
import React, { useState, useEffect, useRef } from "react";
import "./style.css";
import "./workflow.css";

type Row = Record<string, any>;
type Step = "import" | "fields" | "publish" | "all";

class VaultError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request(base: string, path: string, method = "GET", data?: any) {
  const form = data instanceof FormData;
  const r = await fetch(base + path, {
    method,
    headers: data && !form ? { "Content-Type": "application/json" } : {},
    body: data ? (form ? data : JSON.stringify(data)) : undefined,
  });
  const j = await r.json();
  if (!r.ok) {
    if (r.status === 401 && path !== "login")
      window.dispatchEvent(new Event("trackjob-session-ended"));
    throw new VaultError(
      r.status,
      typeof j.detail === "string" ? j.detail : "请求失败",
    );
  }
  return j;
}

export function Library({embedded = false}: {embedded?: boolean}) {
  const req = (path: string, method = "GET", data?: any) => request(embedded ? "/api/v1/library/" : "/local/v1/", path, method, data);
  const [lib, setLibrary] = useState<Row | null>(null),
    [draft, setDraft] = useState<Row | null>(null),
    [checking, setChecking] = useState(true),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [step, setStep] = useState<Step>("import"),
    [path, setPath] = useState(""),
    [value, setValue] = useState(""),
    [scope, setScope] = useState("global"),
    [materials, setMaterials] = useState<string[]>([]),
    [focus, setFocus] = useState(""),
    [target, setTarget] = useState("");

  // 保留尚未提交的字段编辑上下文（按 draft.id 索引），避免切换视图或草稿时丢失用户输入
  const unsavedEditsRef = useRef<
    Record<
      string,
      {
        path: string;
        value: string;
        scope: string;
        focus: string;
        materials: string[];
      }
    >
  >({});

  // 记录当前正在编辑的 draftId
  const currentDraftIdRef = useRef<string>("");

  const refresh = async () => setLibrary(await req("library"));

  useEffect(() => {
    const signedOut = () => {
      setLibrary(null);
      setDraft(null);
      setValue("");
      setTarget("");
      setPath("");
      setFocus("");
      setMaterials([]);
      setStep("import");
      currentDraftIdRef.current = "";
      unsavedEditsRef.current = {};
    };
    window.addEventListener("trackjob-session-ended", signedOut);
    refresh()
      .catch(e => setMessage(e.message))
      .finally(() => setChecking(false));
    return () =>
      window.removeEventListener("trackjob-session-ended", signedOut);
  }, []);

  // 当用户在表单中修改未保存字段时，实时保存到上下文缓存中
  const updateEditingContext = (
    newPath: string,
    newValue: string,
    newScope: string,
    newFocus?: string,
    newMaterials?: string[],
  ) => {
    setPath(newPath);
    setValue(newValue);
    setScope(newScope);
    if (newFocus !== undefined) setFocus(newFocus);
    if (newMaterials !== undefined) setMaterials(newMaterials);

    const draftId = currentDraftIdRef.current;
    if (draftId) {
      unsavedEditsRef.current[draftId] = {
        path: newPath,
        value: newValue,
        scope: newScope,
        focus: newFocus !== undefined ? newFocus : focus,
        materials: newMaterials !== undefined ? newMaterials : materials,
      };
    }
  };

  function openDraft(next: Row) {
    const first = next.facts?.[0];
    const edit = unsavedEditsRef.current[next.id] ?? {
      path: first?.path ?? "",
      value: first?.value ?? "",
      scope: first?.scope ?? "global",
      focus: first?.source_ref ?? "",
      materials: [next.id],
    };
    currentDraftIdRef.current = next.id;
    setDraft(next);
    updateEditingContext(
      edit.path,
      edit.value,
      edit.scope,
      edit.focus,
      edit.materials,
    );
    setStep("fields");
  }

  async function selectDraft(materialId: string) {
    await act(async () => openDraft(await req("drafts/" + materialId)));
  }

  async function act(fn: () => Promise<any>) {
    setMessage("");
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (checking) return <div className="loading">正在载入资料库…</div>;
  if (!lib && embedded) return <section className="panel"><p role="alert">{message || "资料库暂时不可用"}</p><button onClick={() => void refresh().catch(e=>setMessage(e.message))}>重新读取</button></section>;
  if (!lib)
    return (
      <Login
        destination="本机资料库"
        onLogin={async (credentials) => {
          await req("login", "POST", credentials);
          await refresh();
          setMessage("");
        }}
      />
    );

  const storedFact = draft?.facts.find(
    (f: Row) => f.path === path && f.scope === scope,
  );
  const unsavedField = Boolean(path && draft && value !== storedFact?.value);
  const showImport = step === "all" || step === "import";
  const showFields = step === "all" || step === "fields";
  const showPublish = step === "all" || step === "publish";

  return (
    <div className={embedded ? "wf local-library embedded" : "wf local-library"}>
      {!embedded && <div className="vault-heading">
        <div>
          <h1>本机资料库</h1>
          <p className="vault-subtitle">
            安全管理个人简历原文、提取事实字段与申请附件，支持同步至投递工作台。
          </p>
        </div>
        <button
          className="secondary"
          onClick={() => {
            void req("logout", "DELETE")
              .then(() => location.reload())
              .catch((e) => setMessage(String(e)));
          }}
        >
          退出登录
        </button>
      </div>}

      {message && (
        <p role="status" className="wf-banner-message">
          {message}
        </p>
      )}

      {/* 三步流程指引：导入材料 → 核对字段 → 关联附件和发布 */}
      <nav className="library-stepper" aria-label="资料库三步流程指引">
        <button
          type="button"
          className={`step-btn ${step === "import" ? "active" : ""}`}
          onClick={() => setStep("import")}
          aria-pressed={step === "import"}
          aria-label="步骤一：导入材料"
        >
          <span className="step-num">1</span>
          <span className="step-text">
            <strong>导入材料</strong>
            <small>上传并解析原件</small>
          </span>
        </button>
        <span className="step-arrow" aria-hidden="true">
          →
        </span>
        <button
          type="button"
          className={`step-btn ${step === "fields" ? "active" : ""}`}
          onClick={() => setStep("fields")}
          aria-pressed={step === "fields"}
          aria-label="步骤二：核对字段"
        >
          <span className="step-num">2</span>
          <span className="step-text">
            <strong>核对字段</strong>
            <small>比对原文与事实</small>
          </span>
        </button>
        <span className="step-arrow" aria-hidden="true">
          →
        </span>
        <button
          type="button"
          className={`step-btn ${step === "publish" ? "active" : ""}`}
          onClick={() => setStep("publish")}
          aria-pressed={step === "publish"}
          aria-label="步骤三：关联附件和发布"
        >
          <span className="step-num">3</span>
          <span className="step-text">
            <strong>关联附件和发布</strong>
            <small>打包并同步版本</small>
          </span>
        </button>
        <button
          type="button"
          className={`step-btn all-step ${step === "all" ? "active" : ""}`}
          onClick={() => setStep("all")}
          aria-pressed={step === "all"}
          aria-label="查看完整流程视图"
        >
          <span className="step-num">≡</span>
          <span className="step-text">
            <strong>完整流程</strong>
            <small>展示全部步骤</small>
          </span>
        </button>
      </nav>

      {/* 步骤一：导入材料 */}
      {showImport && (
        <article className="library-step-section">
          <div className="section-title-row">
            <h2>
              <span className="section-step-badge">步骤 1</span> 导入材料
            </h2>
            <small>选择 PDF、DOCX 或 JSON，指定用途并解析生成草稿</small>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              act(async () => {
                const newDraft = await req("materials", "POST", form);
                openDraft(newDraft);
              });
            }}
          >
            <div className="wf-fields">
              <label>
                文件
                <input
                  name="file"
                  type="file"
                  required
                  accept=".pdf,.docx,.json"
                />
              </label>
              <label>
                用途
                <select name="purpose">
                  <option value="resume">简历或填表数据</option>
                  <option value="transcript">成绩单</option>
                  <option value="attachment">其他附件</option>
                </select>
              </label>
              <label>
                所属学校
                <input name="school" placeholder="例如：某某大学" />
              </label>
            </div>
            <button className="primary" disabled={busy}>
              导入并解析材料
            </button>
          </form>

          <div className="materials-list-wrap">
            <h3>已导入材料</h3>
            {lib.materials.map((m: Row) => {
              const isCurrent = draft?.id === m.id;
              return (
                <div
                  className={`wf-row ${isCurrent ? "selected" : ""}`}
                  key={m.id}
                >
                  <div className="material-info-cell">
                    <strong>{m.name}</strong>
                    <p>
                      用途：
                      {m.purpose === "resume"
                        ? "简历"
                        : m.purpose === "transcript"
                          ? "成绩单"
                          : m.purpose}
                      {m.school ? ` · ${m.school}` : ""} · ID:{" "}
                      <code>{m.id.slice(0, 12)}</code>
                    </p>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => selectDraft(m.id)}
                  >
                    {isCurrent ? "正在核对" : "核对字段与原文"}
                  </button>
                </div>
              );
            })}
            {!lib.materials.length && (
              <p className="wf-subtle">暂未导入任何材料，请先上传首份简历。</p>
            )}
          </div>
        </article>
      )}

      {/* 步骤二：核对字段与原文 */}
      {showFields && (
        <article className="library-step-section">
          <div className="section-title-row">
            <h2>
              <span className="section-step-badge">步骤 2</span> 核对字段与原文
            </h2>
            <small>核对事实、值与原文出处，按全局或具体岗位确认字段更正</small>
          </div>

          {!draft && (
            <div className="wf-empty-hint">
              <p>请先选择需要核对的材料。</p>
              {lib.materials.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => selectDraft(lib.materials[0].id)}
                >
                  核对材料 · {lib.materials[0].name}
                </button>
              )}
            </div>
          )}

          {draft && (
            <>
              <div className="draft-header-summary">
                <strong>
                  当前核对材料：
                  {lib.materials.find((m: Row) => m.id === draft.id)?.name ||
                    draft.id.slice(0, 12)}
                </strong>
                <span>修订版本：r{draft.revision}</span>
              </div>

              <details className="draft-accordion">
                <summary>
                  与当前版本的差异（{draft.changes?.length || 0} 项）
                </summary>
                {draft.changes?.map((d: Row) => (
                  <p key={d.path + "|" + d.scope} className="diff-item">
                    <code>{d.path}</code> ({d.scope})：{d.before || "空"} →{" "}
                    <strong>{d.after || "空"}</strong>
                  </p>
                ))}
                {!draft.changes?.length && (
                  <p className="wf-subtle">与已有版本无差异。</p>
                )}
              </details>

              {draft.issues?.length > 0 && (
                <div className="draft-issues-box">
                  <strong>发现的问题：</strong>
                  {draft.issues.map((i: string) => (
                    <p key={i}>{i}</p>
                  ))}
                </div>
              )}

              {draft.conflicts?.length > 0 && (
                <div className="draft-conflicts-box" role="alert">
                  <strong>字段冲突：</strong>
                  {draft.conflicts.map((c: Row) => (
                    <p className="wf-error" key={c.path + "|" + c.scope}>
                      冲突：<code>{c.path}</code> · 已有：{c.previous} ·
                      新材料：{c.incoming}
                    </p>
                  ))}
                </div>
              )}

              <details open className="draft-accordion">
                <summary>
                  提取事实字段（共 {draft.facts?.length || 0} 个）
                </summary>
                <div className="facts-list">
                  {draft.facts?.map((f: Row) => {
                    const isSelectedField =
                      path === f.path && scope === f.scope;
                    return (
                      <div
                        className={`wf-row fact-row ${isSelectedField ? "selected-fact" : ""}`}
                        key={f.path + "|" + f.scope}
                      >
                        <div className="fact-main">
                          <strong>{f.path}</strong>
                          <span className="fact-val">{f.value}</span>
                          {f.scope !== "global" && (
                            <span className="fact-scope-badge">{f.scope}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            updateEditingContext(
                              f.path,
                              f.value,
                              f.scope,
                              f.source_ref || "",
                            );
                          }}
                        >
                          核对并编辑
                        </button>
                      </div>
                    );
                  })}
                </div>
              </details>

              {focus && (
                <div className="span-reference-box">
                  <strong>字段引用的原文定位：</strong>
                  <code>{focus}</code>
                  <pre className="original-span-text">
                    {draft.spans?.[focus.split("#").pop() || ""] ||
                      "见字段引用的原件位置"}
                  </pre>
                </div>
              )}

              <details className="draft-accordion">
                <summary>
                  全部提取的原文片段（{Object.keys(draft.spans || {}).length}{" "}
                  处）
                </summary>
                <div className="spans-list">
                  {Object.entries(draft.spans || {}).map(([k, v]) => (
                    <div key={k} className="span-item">
                      <code>{k}</code>
                      <pre>{String(v)}</pre>
                    </div>
                  ))}
                </div>
              </details>

              {/* 字段编辑与更正表单：切换视图时保留输入内容 */}
              <div className="field-edit-card">
                <h3>更正字段</h3>
                <div className="wf-fields">
                  <label>
                    字段路径
                    <input
                      value={path}
                      onChange={(e) =>
                        updateEditingContext(e.target.value, value, scope)
                      }
                      placeholder="例如：education.school"
                    />
                  </label>
                  <label>
                    确认值
                    <input
                      value={value}
                      onChange={(e) =>
                        updateEditingContext(path, e.target.value, scope)
                      }
                      placeholder="确认的事实值"
                    />
                  </label>
                  <label>
                    适用范围
                    <input
                      value={scope}
                      onChange={(e) =>
                        updateEditingContext(path, value, e.target.value)
                      }
                      placeholder="global 或具体岗位 ID"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !path}
                  onClick={() =>
                    act(async () => {
                      const url = "drafts/" + draft.id;
                      try {
                        setDraft(
                          await req(url, "PATCH", {
                            revision: draft.revision,
                            changes: [{ path, value, scope }],
                          }),
                        );
                      } catch (error) {
                        if (
                          error instanceof VaultError &&
                          error.status === 409
                        ) {
                          setDraft(await req(url));
                          throw new Error(
                            "草稿已变化。已读取最新版本，请核对原文和当前输入后再保存。",
                          );
                        }
                        throw error;
                      }
                      setMessage(`字段 ${path} 已成功保存更正`);
                    })
                  }
                >
                  保存更正
                </button>
              </div>
            </>
          )}
        </article>
      )}

      {/* 步骤三：关联附件和发布 */}
      {showPublish && (
        <article className="library-step-section">
          <div className="section-title-row">
            <h2>
              <span className="section-step-badge">步骤 3</span>{" "}
              关联申请附件和发布
            </h2>
            <small>选定随附材料，生成正式版本并同步至工作台</small>
          </div>

          {!draft && (
            <div className="wf-empty-hint">
              <p>请先在步骤一或步骤二中选择材料草稿，再执行关联附件与发布。</p>
            </div>
          )}

          {draft && (
            <>
              {unsavedField && (
                <div className="wf-callout wf-callout-warning" role="status">
                  <p>
                    「{path}」有尚未保存的编辑。发布将使用草稿中已保存的字段。
                  </p>
                  <button
                    className="secondary"
                    onClick={() => setStep("fields")}
                  >
                    返回核对字段
                  </button>
                </div>
              )}
              <h3>关联随附材料</h3>
              <p className="wf-subtle">
                勾选需要随此简历版本一同发布的附件（如成绩单、作品集）：
              </p>
              <div className="materials-checkbox-list">
                {lib.materials.map((m: Row) => {
                  const isChecked =
                    materials.includes(m.id) || m.id === draft.id;
                  return (
                    <label key={m.id} className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={m.id === draft.id}
                        onChange={(e) => {
                          const updated = e.target.checked
                            ? [...materials, m.id]
                            : materials.filter((id) => id !== m.id);
                          updateEditingContext(
                            path,
                            value,
                            scope,
                            focus,
                            updated,
                          );
                        }}
                      />{" "}
                      <span>
                        <strong>{m.name}</strong>（
                        {m.purpose === "resume"
                          ? "简历主件"
                          : m.purpose === "transcript"
                            ? "成绩单"
                            : "附件"}
                        ） · <code>{m.id.slice(0, 12)}</code>
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="publish-action-box">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !draft.facts?.length}
                  onClick={() =>
                    act(async () => {
                      const v = await req(
                        "drafts/" + draft.id + "/publish",
                        "POST",
                        {
                          material_ids: materials,
                        },
                      );
                      setMessage(
                        "已发布资料版本 " +
                          v.version_id.slice(0, 12) +
                          (v.pending
                            ? " · 等待同步到工作台"
                            : " · 工作台已同步完成"),
                      );
                    })
                  }
                >
                  发布资料版本
                </button>
              </div>
            </>
          )}

          <div className="published-versions-box">
            <h3>已发布版本与同步状态</h3>
            {lib.versions.map((v: string) => {
              const isPending = lib.pending?.includes(v);
              return (
                <div key={v} className="wf-row">
                  <span>
                    版本 <code>{v.slice(0, 12)}</code>
                  </span>
                  <span
                    className={`sync-tag ${isPending ? "pending" : "synced"}`}
                  >
                    {isPending ? "等待同步" : "已同步"}
                  </span>
                </div>
              );
            })}
            {!!lib.pending?.length && (
              <div className="retry-sync-box">
                <p>存在未同步到工作台的版本，可点击重试同步：</p>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => act(() => req("sync", "POST", {}))}
                >
                  重试同步到工作台
                </button>
              </div>
            )}
          </div>
        </article>
      )}

      {/* 补充功能模块：岗位快照与申请渠道 */}
      {lib.versions.length > 0 && (
        <article>
          <h2>导入候选岗位快照</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              act(async () => {
                const r = await req("sources", "POST", d);
                setMessage(
                  "快照已处理 · 更新 " +
                    r.changed +
                    "，未变 " +
                    r.unchanged +
                    "，待补详情 " +
                    r.needs_detail +
                    "，失败 " +
                    r.errors,
                );
              });
            }}
          >
            <label>
              岗位快照文件 (.json)
              <input type="file" name="file" accept=".json" required />
            </label>
            <input
              type="hidden"
              name="profile_version"
              value={lib.versions[lib.versions.length - 1]}
            />
            <button className="secondary" disabled={busy}>
              按最新资料版本匹配
            </button>
          </form>

          {!!lib.scans?.length && (
            <details className="draft-accordion">
              <summary>最近扫描范围（{lib.scans.length} 次）</summary>
              {lib.scans
                .slice()
                .reverse()
                .map((s: Row, i: number) => (
                  <div key={i} className="scan-record">
                    <p>
                      读取 {s.rows} 条 · 更新 {s.changed} · 待补详情{" "}
                      {s.needs_detail} · 失败 {s.errors}
                    </p>
                    {s.coverage?.length ? (
                      <pre>{JSON.stringify(s.coverage, null, 2)}</pre>
                    ) : (
                      <p className="wf-subtle">此快照未提供覆盖页数。</p>
                    )}
                  </div>
                ))}
            </details>
          )}

          <details className="draft-accordion">
            <summary>从 Moka 职位链接导入</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const d = Object.fromEntries(new FormData(e.currentTarget));
                act(async () => {
                  const r = await req("moka", "POST", {
                    ...d,
                    profile_version: lib.versions[lib.versions.length - 1],
                  });
                  setMessage("已处理岗位 " + r.rows + "，失败 " + r.errors);
                });
              }}
            >
              <label>
                官网职位链接
                <input name="url" type="url" required />
              </label>
              <div className="wf-fields">
                {[
                  ["company", "公司"],
                  ["location", "城市"],
                  ["kind", "岗位性质"],
                ].map(([n, l]) => (
                  <label key={n}>
                    {l}
                    <input name={n} required />
                  </label>
                ))}
              </div>
              <button className="secondary" disabled={busy}>
                读取职位
              </button>
            </form>
          </details>
        </article>
      )}

      <article>
        <h2>申请渠道配置</h2>
        {lib.targets?.map((t: Row) => (
          <p key={t.url + "|" + t.account} className="target-item">
            {t.account} · <code>{t.url}</code>
          </p>
        ))}
        <details className="draft-accordion">
          <summary>配置网页表单或招聘邮箱模板</summary>
          <p className="wf-subtle">
            模板保存在本机。网页模板绑定岗位、账号、区块和回执位置；邮件模板绑定收件人、主题和正文。
          </p>
          <label>
            已核对的渠道模板 (JSON)
            <textarea
              rows={8}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="请输入 JSON 格式渠道配置"
            />
          </label>
          <button
            className="secondary"
            disabled={busy || !target}
            onClick={() =>
              act(async () => {
                const r = await req("targets", "PUT", JSON.parse(target));
                setMessage("已保存渠道：" + r.url);
              })
            }
          >
            保存渠道配置
          </button>
        </details>
      </article>
    </div>
  );
}

