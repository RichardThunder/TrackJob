# TrackJob 前端 API 联调手册

## 统一工作台与数据接入

本机部署的资料库在 `/?view=library`，使用工作台 Cookie。会话响应的 `library` 表示此部署启用了本地资料能力。以下接口相对于 `/api/v1`。旧资料库端口的首页跳转至合并后的界面；后文的 /local/v1 登录示例用于兼容已有客户端。

| 操作 | 请求与行为 |
| --- | --- |
| 获取与更新来源 | GET/POST /sources；PUT /sources/{id}。字段为 name、kind（website/resource/file）、target、minutes，可选 company、selector。网站目标可直接使用登录后的推送列表 URL |
| 上传来源 JSON | POST /sources/files，multipart 字段 file，最多 3 MB。同名上传会替换后续检查读取的文件 |
| 暂停 / 恢复 / 立即抓取 | POST /sources/{id}/action，传 action=pause、enable 或 now。检查自动到期触发；登录中断后需手动重试 |
| Agent 上报 | PUT /scans/{uuid}，设备或普通 Agent Bearer；传 revision、source、state、stage、可选 total 和累计 processed、added、changed、unchanged、needs_detail、errors。changed 包含新增。相同版本重试须同内容；生产者可 GET 同一路径获取最新状态 |
| 查看 / 停止 / 复核扫描 | GET /scans、POST /scans/{uuid}/stop、POST /scans/{uuid}/review。stop 请求由生产者在批次边界确认；历史复核保留原扫描结果 |
| 统一资料路由 | /library/library、/library/materials、/library/drafts/{id}、/library/drafts/{id}/publish 等；方法与本机资料库路由表一致。仅工作台浏览器会话可访问 |
| 解析数据 | POST /imports/preview，传 kind=jobs 或 history、text、可选 filename、use_ai。返回 id、method、rows、errors。自由文本、非标准记录使用模型，标准 JSON、JSONL、CSV 可直接映射 |
| 确认入库 | POST /imports/{id}/commit，传 indices（从 0 开始的预览行号数组），返回 items（含 job_id）和逐行错误。岗位来源文件和引文保存在岗位 data.import 中。历史记录以公司、岗位、阶段、依据和可验证日期展示；缺少依据保留待核实 |

默认模型使用 Mac 上的 LM Studio 兼容服务，Compose 地址为 `http://host.docker.internal:1234/v1`。可通过 `TRACKJOB_INTAKE_MODEL_URL` 和 `TRACKJOB_INTAKE_MODEL` 配置。模型需要支持 chat/completions 的 JSON Schema 输出。日常 Mac 环境使用桌面连接处理网站登录；独立演示容器提供文件、HTTP 资源与本机模型。JSON 文件来源通过界面上传，或更新日常部署 `.local/workflow-compose/vault/sources/` 中的同名文件。Docker 与 Mac 须保持运行以执行定时检查。

## 独立演示环境

在项目根目录运行以下命令。该 Compose 项目只有工作台与资料库两个服务，有独立的 SQLite 数据卷。示例数据包括演练简历、三个岗位、匹配结果、一条已有进度的申请、待本人处理和排队中的任务。演练任务没有执行器消费。

```sh
docker compose -f docker/frontend-lab/compose.yaml up -d --build --wait
docker compose -f docker/frontend-lab/compose.yaml exec -T web python /lab/seed.py
```

从浏览器打开工作台 `http://localhost:18890/`，资料库 `http://localhost:18891/`。两个入口的默认账号和密码均为 `admin`。这两个地址只绑定本机回环。使用 localhost 可以与日常使用 127.0.0.1 的浏览器 Cookie 分开。停止演示服务用 `docker compose -f docker/frontend-lab/compose.yaml stop`，数据保存在命名卷中。

### 终端连通、登录和读取

```sh
web=http://localhost:18890
vault=http://localhost:18891
jar=$(mktemp -d)
curl -fsS "$web/health"
curl -fsS "$web/openapi.json" -o "$jar/workbench.json"
curl -fsS -c "$jar/web.cookie" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin"}' "$web/api/v1/session"
curl -fsS -b "$jar/web.cookie" "$web/api/v1/workflow/runs"
curl -fsS -c "$jar/vault.cookie" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin"}' "$vault/local/v1/login"
curl -fsS -b "$jar/vault.cookie" "$vault/local/v1/openapi.json" -o "$jar/vault.json"
curl -fsS -b "$jar/vault.cookie" "$vault/local/v1/library"
```

工作台 Swagger UI 在 `/docs`。两份在线 OpenAPI 包含当前运行版本的全部路由、路径与查询参数、具名输入模型和校验规则。部分响应和资料库字典输入没有逐字段声明，下面补充页面实际依赖的结构和约束。

仓库保留同版本的两份 JSON，离线开发可以直接读取。[工作台 OpenAPI](workbench.openapi.json) · [资料库 OpenAPI](vault.openapi.json)

## 会话与角色

| 凭据 | 适用操作 |
| --- | --- |
| 工作台 Cookie trackjob_session | 普通业务读写，工作流读、入队、授权、撤销、人工恢复、确认尝试未成功及读取工作流截图 |
| 资料库 Cookie vault | 资料、草稿、发布、同步、岗位导入、渠道模板和资料库 OpenAPI。用于旧 /local/v1 客户端的兼容登录 |
| 普通 Agent Bearer | 通用业务 API；创建和撤销令牌需要工作台 Cookie |
| 设备 Bearer | 注册版本、报告匹配、读取工作流、范围授权调度、领取与续租、提交区块和回执等。该凭证保留在执行器 |
| Hermes 回调签名 | 专用回调按时间戳与原始请求体验签 |

工作台及旧版 API 的兼容登录均使用 HttpOnly Cookie。前端同源 fetch 自动带相应 Cookie。工作台 GET /api/v1/session 返回 authenticated 布尔值；资料库 GET /local/v1/library 在未登录时返回 401。工作流仅操作员接口在会话无效或角色不符时可返回 403，前端需要与无权限及跨来源错误区分。

## 工作台路由

下表路径相对于 `/api/v1`。常规列表包装在 `items` 中，工作流集合直接返回数组。

| 请求 | 输入与返回 |
| --- | --- |
| GET /session、POST /session、DELETE /session | 登录传 username、password；读或变更会话后取 authenticated |
| GET /dashboard | jobs、total、verified、pending_verification、unknown_applied_date、by_status、trend、recent_events、到期统计 |
| GET /jobs、POST /jobs | 查询 q/company；批量传 jobs[] 和可选 idempotency_key。每项至少 company、title；响应 items[] 和 errors[]，用 index 定位部分失败 |
| GET /applications、POST /applications | 按 status/q/source 查；登记传 job_id、状态、可选时间及证据，返回申请详情。未知真实投递时间保留 null |
| GET /applications/{id}、PATCH /applications/{id} | 查看岗位、状态及事件；PATCH 传 next_check_at（带时区或 null）安排或取消核查 |
| POST /applications/{id}/progress、POST /applications/{id}/check | 前者按需传 status、occurred_at、note、evidence、corrects_event_id、idempotency_key；后者创建或返回活动核查 |
| GET /checks、POST /checks/{id}/retry、POST /checks/{id}/result | 查询、重试或报告核查。outcome 可取 changed、unchanged、needs_human、failed |
| GET /evidence/{name}、GET/POST /tokens、DELETE /tokens/{id} | 受保护的历史证据图片及凭证管理；新凭证明文只在创建响应出现 |
| POST /callbacks/hermes | 机器回调；使用 x-webhook-timestamp 和 x-webhook-signature-v2 |

## 工作流路由

以下路径相对于 `/api/v1/workflow`。

| 请求 | 使用方与字段 |
| --- | --- |
| GET /profiles、/matches、/grants、/runs | 页面并行加载。资料列表含 id、materials、material_info；匹配含 job_id、profile、summary.{eligible,basis,gaps}；授权含 policy、capacity、allocated、expires、revoked |
| POST /grants、POST /grants/{id}/revoke | 操作员。创建传 mode、account、channels、limit、expires、idempotency_key。selected 必须给 job_ids，scope 必须给 cities/keywords/kinds，可给 exclude_keywords |
| POST /runs | 传 job_id、grant_id、profile_version、material_ids、account_ref、channel、idempotency_key。返回 id、state，重复同一有效岗位与账号可能返回既有任务 |
| GET /runs/{id} | 返回任务字段及 job、blocks[]、history[]。块包含 entry、revision、snapshot.{save_state,verified_fields,next_action,workspace}；部分字段、result、回执 ID 可能为空 |
| POST /runs/{id}/resume、POST /runs/{id}/confirm-absent | 操作员恢复时可附 profile_version/material_ids；确认未提交需 attempt_id、evidence 和 executor_stopped=true，须已人工核实 |
| GET /evidence/{id}、GET /export | 前者是操作员可读的回执图片；后者返回文本，不能统一当 JSON 处理 |
| POST /profiles、/matches、/source-jobs | 设备登记版本材料清单、匹配和岗位；工作台不会收到简历事实值 |
| POST /claims、POST /runs/{id}/renew 或 /pause | 设备领取后取 epoch；无任务返回 204。后续写入带 lease_epoch，暂停还给 reason |
| PUT /runs/{id}/browser-context、/runs/{id}/blocks/{entry}、/runs/{id}/preview | 设备报告工作空间、每一块的保存情况和最终预览。块写入带 revision，过时或同版不同内容会冲突 |
| POST /runs/{id}/attempts、/attempts/{attempt}/result、/runs/{id}/existing、/runs/{id}/evidence | 执行器登记尝试、回传结果、发现已有记录及上传证据。网页 UI 只展示来自后端的结果 |

状态取自服务响应。queued 为排队，filling 为填写，ready 为就绪，needs_user 需本人处理，verifying 待核实，verified 已核实，mail_sent 仅表示邮件已发，closed 已关闭。申请记录另有 unknown、submitted、screening、assessment、interview、offer、rejected、withdrawn 等阶段。

例如任务详情返回以下字段节选。页面根据任务的 state 展示暂停原因，根据每个块的 snapshot 展示保存和核对进度。这里的字段来自独立演示服务。

```json
{
  "state": "needs_user",
  "note": "演练表单需要本人确认毕业日期",
  "blocks": [{
    "entry": "教育经历-0",
    "revision": 1,
    "snapshot": {
      "save_state": "verified",
      "verified_fields": 2,
      "next_action": "读取下一块",
      "workspace": "演练工作空间"
    }
  }]
}
```

## 本机资料库路由

以下路径相对于 `/local/v1`。

| 请求 | 输入与返回 |
| --- | --- |
| POST /login、DELETE /logout、GET /library | 登录同上，写返回 ok。library 返回 drafts、materials、versions、pending、scans 和 targets |
| POST /materials | multipart 文件 file、用途 purpose（resume/transcript/attachment）、学校 school。PDF、DOCX、JSON，最多 25 MB；返回 id、revision、facts、spans、changes、issues、conflicts |
| GET /drafts/{id}、PATCH /drafts/{id} | 获取整份草稿；保存传 revision 和 changes[]，每项含 path、value、scope。返回更新过的草稿；409 时先重读并核对新值 |
| POST /drafts/{id}/publish、POST /sync | 发布传 material_ids[]，返回 version_id、pending；pending 为真表示本地版本已创建且同步尚待完成。重试同步成功返回 ok |
| POST /sources、POST /moka | 前者为 multipart 岗位快照 file 和 profile_version（最多 20 MB）；后者传 url、company、location、kind、profile_version，返回导入报告 |
| GET/PUT /targets | 获取已配置的 url/account 摘要或保存渠道模板。模板字段按网页/邮件渠道变化，保持在本机 |
| GET /openapi.json | 已登录资料库用户获取机器可读的本机接口定义 |

## 写入和错误

用户一次授权或入队意图使用一个 idempotency_key；因网络问题重发同一请求时复用该键，同键改变请求体可能返回 409。读请求可自动刷新。401 触发当前入口重新登录；403 显示来源或权限错误；404 提示记录不存在；409 展示冲突或授权失效并刷新相关实体；413 提示文件过大；422 展示 detail（可能为校验数组）；503 提示同步服务或登录配置不可用。错误应保留用户输入。真实投递、浏览器操作和邮件发送均不属于前端联调步骤。

## Vite 热更新

在 frontend 已安装依赖后，从项目根目录执行以下命令。预览工作台在 `http://localhost:5173/`，统一资料库在同一开发端口的 `/?view=library`，沿用工作台会话。

```sh
TRACKJOB_DEV_WEB=http://127.0.0.1:18890 TRACKJOB_DEV_VAULT=http://127.0.0.1:18891 \
  npm --prefix frontend run dev -- --host localhost --port 5173 --strictPort
```

浏览器通过 Vite 的同源代理访问两个演示 API。调试合并后的资料库使用 /?view=library；/profile.html 保留给旧资料库服务的兼容调试。

## 给本地 agy 复用

把 frontend 源码、本文、功能设计和两份 JSON 契约放入独立工作目录，即可在该目录启动 agy。可一并复制 `docker/frontend-lab/probe.py`。该脚本使用 Python 标准库和演示账号登录、读取两套 API，输出任务区块和资料计数。更新契约时在项目根目录运行下列命令。

```sh
python3 docker/frontend-lab/probe.py --schemas docs/frontend
```

在已准备的副本中运行 `agy --mode accept-edits -i '按 docs 中的功能设计优化执行队列和资料库，运行 python3 probe.py 读取本机演示数据，再构建 frontend。'`，可在终端逐次批准具体命令。演示项目与日常使用的 Compose 项目分别管理。
