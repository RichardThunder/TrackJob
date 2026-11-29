# TrackJob

TrackJob 是个人自托管的求职工作台。外部 Agent 写入岗位与申请，后台按期交给 Hermes 复查，网页提供来源、时间线、证据和统计。完整约定见 [v1 规格](docs/specs/001-trackjob.md)。

本机版默认打开 [AI 运行看板](http://127.0.0.1:18790/)。在「抓取与信息源」设置网站、推送页、资源或 JSON 文件的检查周期，在「问题中心」处理阻塞的任务，在「资料库」维护简历。「数据导入」支持 AI 提取、预览与选定行入库。[运行工作台规格](docs/specs/003-ai-operations/spec.md) · [接口与模型配置](docs/frontend/api.md) · [本地浏览器与多模型接入的架构提案](docs/specs/004-model-connections/plan.md)

## 在 Mac 上用 Docker Compose 运行（SQLite）

先启动 Docker Desktop，安装 ego-browser，并在终端进入本机版 Compose 目录。首次启动会构建镜像、准备私有数据目录、注册浏览器连接程序，然后启动服务。

```sh
cd /Users/richard/code/TrackJob/docker/local
./start.sh
```

在其他目录检出项目时，进入该项目的 `docker/local` 即可。从本机脚本版切换时，先退出原来的 `run-workflow-local.sh serve`。首次启动检测到 `.local/workflow-dev/server.db` 时，会将已有岗位、申请、材料、资料版本、回执及口令复制到 `.local/workflow-compose/`。数据库通过 SQLite 备份接口复制并校验。已有容器数据目录在后续启动时直接复用。

| 服务 | 作用 | 入口 |
|---|---|---|
| `web` | 工作台、投递队列、申请时间线、SQLite | [投递工作台](http://127.0.0.1:18790/) |
| `vault` | 简历解析、简体中文及英文 OCR、资料版本、岗位匹配 | [资料库](http://127.0.0.1:18790/?view=library) |
| `runner` | 领取任务、分块填写、恢复、回执登记 | 在工作台查看进度，健康检查同时验证数据库 API 和桌面连接 |
| `fixture` | 使用虚构简历测试完整流程的招聘页 | 仅本机 18792 端口 |
| `init`、`demo` | 分别负责准备私有目录、按需运行仿真申请 | `init` 成功退出属于正常状态 |

首次启动后，以下命令均在 `docker/local` 运行。默认镜像标签是 `trackjob-workflow:local`。用 `docker compose up -d --build --wait` 可以重新构建并启动。已有镜像也可以直接 `docker compose up -d --wait`。

```sh
docker compose ps -a
docker compose logs --tail 100 web vault runner
docker compose run --rm demo
docker compose restart
docker compose down
docker compose up -d --wait
```

已有 Hermes 复查服务的用户可在 `docker/local/.env` 填写 `HERMES_URL` 和 `HERMES_SECRET`，运行 `docker compose --profile hermes up -d` 启用复查进程。

两个入口的默认账号和密码均为 `admin`。当前登录信息见 `.local/workflow-compose/登录信息.txt`。自定义账号名可在 `docker/local/.env` 设置 `TRACKJOB_USERNAME` 后运行 `docker compose up -d`。数据库、原始材料与回执都通过目录挂载持久化。备份时先 `docker compose down`，复制整个私有目录，再启动。浏览器登录态和 Gmail OAuth 授权随当前 Mac 用户保存。Gmail 首次授权仍在宿主机执行下文的 `mail-login`。

Mac 连接程序由 `launchd` 在当前用户登录时运行，只监听 `127.0.0.1:18793`。容器向它发送已定义的浏览器动作。文件上传映射到当前资料库，邮件操作按需从钥匙串取得短期访问令牌。Compose 停止后投递执行器随即停止。桌面连接异常时可运行 `launchctl print gui/$(id -u)/local.trackjob.compose-desktop` 检查状态，重新安装使用 `python3 mac_bridge.py install`。本机模型地址在 `docker/local/.env` 中填写，例如 `TRACKJOB_MODEL_URL=http://host.docker.internal:1234/v1`，同时设置服务提供的 `TRACKJOB_MODEL` 名称。修改配置后重新运行 `docker compose up -d`。

发到另一台同架构 Mac 时，可以运行 `./docker/local/package.sh` 生成包含镜像、Compose 文件和桌面连接程序的压缩包。解压后进入其中的 `TrackJob/docker/local`，执行 `./start.sh` 即会从包内载入镜像。[分发包运行说明](docker/local/README.md)

## 简历建档与自动投递

开发时可直接运行工作台、个人资料库、执行器、Preview 浏览器服务和仿真招聘页。需要 Python 3.13、uv、Node.js 22 或更新版本，以及 npm。默认用 Preview 打开新的投递空间，优先使用 Mac 上的 Google Chrome，未安装时由 Playwright 安装 Chromium。设置 `TRACKJOB_DEV_BROWSER=ego` 可切换新任务到本机 ego-browser。跟踪网站来源仍使用 ego-browser。扫描件识别使用 Tesseract 及对应语言数据，默认中文简体与英文。

```sh
cd /Users/richard/code/TrackJob
./scripts/run-workflow-local.sh serve
```

打开 [投递工作台](http://127.0.0.1:18790/) 和 [资料库](http://127.0.0.1:18790/?view=library)。开发数据默认位于 `.local/workflow-dev/`，可通过 `TRACKJOB_DEV_DIR` 指定其他目录。登录信息放在该目录的 `登录信息.txt`。工作台和 Preview 服务仅监听本机，Preview 浏览器的配置也保存在该开发目录下。可用下面的命令跑一份完整的虚构申请，随后在工作台查看两条教育经历、回执截图和申请时间线。若启动时指定了开发数据目录或端口，演练命令使用相同的设置。

```sh
./scripts/run-workflow-local.sh sample
```

1. **首次建档。** 在本机资料库上传简历 PDF、DOCX 或已有填表 JSON。扫描 PDF 逐页识别。打开「字段与原文」核对来源，补充缺失值，选择通用或特定岗位范围。把对外发送的简历、成绩单等作为附件加入同一资料版本，再点「发布资料版本」。JSON 用于生成填表数据。已发布版本独立保留，待同步版本可以重试。
2. **选岗和匹配。** 导入实习僧岗位核查快照，或在「从 Moka 职位链接导入」中填写官网详情页。查看匹配依据和缺项。工作台按公司和官网剩余名额列出最多五倍名额的候选。JSON 快照可以提供 `role_family` 关联跨城市同方向岗位。
3. **绑定申请渠道。** 在本机资料库「申请渠道」保存经过核对的目标。官网模板指定岗位链接、账号、表单、每条经历的识别字段、保存位置和回执。可选 `history_url` 指向同源应聘记录，`account_files` 指向账号附件列表，`precheck` 和 `preview_required` 核对志愿、城市与声明。仿真岗位的完整可运行模板见 [demo.py](local_runner/demo.py)，支持的字段见 [targets.py](local_runner/targets.py)。招聘网站变更、登录过期或必填事实缺失时，工作台会显示接手原因。
4. **授权并入队。** 在工作台「授权与资料」选择仅检索、指定岗位或按范围自动投递，填写账号、渠道、数量和期限。创建任务时绑定岗位、资料版本和本次附件。执行器领取后进入对应公司空间，每次处理一个可编辑区块。已保存的教育、工作或项目条目先与网页记录核对，再填下一条。
5. **核实结果。** 「执行队列 → 查看进度」显示区块、资料版本、附件、接手原因和回执。官网回执核实后进入既有申请时间线。发件成功先记「邮件已发送」，明确的招聘方回复可升级为「已核实」。提交后断线先查记录。只有本人已核实官网没有申请且停止旧执行器，才可登记依据后重新排队。

**模型与邮件配置。** 标准字段、人工映射和已验证缓存可直接运行。自由文本语义提取或陌生字段映射可连接兼容 Chat Completions 的本机端点，启动前设置 `TRACKJOB_MODEL_URL`（含服务的 API 前缀）与 `TRACKJOB_MODEL`，需要时设置 `TRACKJOB_MODEL_KEY`。远程端点必须逐用途设置 `TRACKJOB_REMOTE_MODEL_USES`，可选 `extract`、`match`、`map`。其中 `extract` 会发送待提取的原文片段。无模型且原文结构无法识别时，在原文旁补录字段。Gmail 使用用户自己的桌面 OAuth 客户端，令牌保存在本机钥匙串。授权时指定的账号名须和任务「申请账号」一致。

```sh
./scripts/run-workflow-local.sh mail-login /path/to/client_secret.json '我的申请邮箱'
./scripts/run-workflow-local.sh scan '/path/to/实习僧岗位核查-2026-11-25.json' --profile VERSION_ID
./scripts/run-workflow-local.sh scan '/path/to/快照目录' --profile VERSION_ID --interval 86400
./scripts/run-workflow-local.sh export '/path/to/简历投递记录.md'
```

目录模式每次读取最新日期的实习僧核查文件。默认只匹配岗位。在已有范围授权下，增加 `--grant GRANT_ID --material MATERIAL_ID --account 账户名 --channel web` 才可调度投递。导出器只替换受管区段，保留手写备注。VPS 部署的服务与 Mac 执行器使用相同的独立 `TRACKJOB_DEVICE_TOKEN`，Mac 另外设置 `TRACKJOB_BASE_URL` 和私有资料目录 `TRACKJOB_VAULT`，启动 `python -m local_runner.worker`。本机演练启动器始终连接自己的回环服务。

实现对应的 [需求](docs/specs/002-application-workflow/spec.md)、[组件交接与接口](docs/specs/002-application-workflow/plan.md)、[任务与文件](docs/specs/002-application-workflow/task.md) 和 [实测结果](docs/specs/002-application-workflow/checklist.md) 保存在项目内。

## VPS 的 PostgreSQL Compose 部署

下列命令在项目根目录执行。该部署沿用既有 VPS 的数据库和 Hermes 复查服务。

1. 复制 `.env.example` 为 `.env`，为 `TRACKJOB_PASSWORD`、`SESSION_SECRET`、`POSTGRES_PASSWORD` 分别生成独立随机值（如 `openssl rand -hex 32`），设置文件权限为 600。数据库密码采用 URL 安全字符。
2. 配置 `HERMES_URL`、`HERMES_SECRET` 后执行 `docker compose up -d --build`。首次只运行看板可用 `docker compose up -d --build db web`，之后再启动 worker。
3. 默认打开 http://127.0.0.1:8789，使用 `TRACKJOB_USERNAME`（默认 `admin`）及工作台密码登录。数据库存储于命名卷，本地导入的截图存储于 `.local/evidence`。反向代理对外提供 HTTPS 时设置 `COOKIE_SECURE=true`。Compose 中的 Hermes 地址必须从 worker 容器可达。

## Agent 接入

登录工作台，在令牌管理中创建访问令牌。MCP 客户端使用站点的 `/mcp` 和 HTTP 头 `Authorization: Bearer <token>`。REST 的交互文档位于 `/docs`，机器可读契约位于 `/openapi.json`。岗位详情链接带 `url_is_detail: true` 可用于去重。公共招聘列表应传独立来源编号。

将 [trackjob](skills/trackjob) 目录复制到目标 Agent 的 skills 目录。REST 客户端使用 `TRACKJOB_BASE_URL`、`TRACKJOB_TOKEN`：

```sh
echo '{"q":"后端"}' | python3 skills/trackjob/scripts/trackjob.py search_jobs
```

在 Hermes Gateway 中启用 Webhook，创建专用订阅。Hermes MCP 配置需指向 TrackJob，并带可撤销令牌。路由工具集需包含对应 MCP 服务和可用的招聘记录读取工具。

```sh
hermes webhook subscribe trackjob-check \
  --events application.check_requested --skills trackjob --deliver log \
  --prompt '使用 trackjob skill 核实申请 {application_id}，回写任务 {task_id} 的结果。'
```

把订阅地址和密钥填入 worker 的环境变量。网页“立即复查”和调度器使用同一派发流程。登录过期时在队列中查看原因，处理后重试。

## 历史导入

```sh
python3 scripts/import_history.py "/path/to/简历投递记录.md" --report preview.json
# 在环境中设置 TRACKJOB_BASE_URL、TRACKJOB_TOKEN、TRACKJOB_EVIDENCE_DIR 后执行
python3 scripts/import_history.py "/path/to/简历投递记录.md" --apply --report result.json
```

报告含来源行、需要人工核对的叙述、逐条导入结果和关联 ID，适合保存在私有目录。若同目录另有此前的“简历投递总记录”，可用相同命令导入。原记录保留不动。

## 本机开发和验证

使用 Python 3.13 建立虚拟环境并安装 `backend/requirements.txt`，在 frontend 下运行 `npm ci && npm run build`。设置 `.env`，加载环境后分别运行 `uvicorn backend.app:app` 和 `python -m backend.worker`。未设置 DATABASE_URL 时使用当前目录的 SQLite；正式部署推荐 PostgreSQL。

```sh
python -m pytest -q backend/tests
(cd frontend && npm ci && npm run build)
docker compose config --quiet
```

### 当前部署：VPS 网站，Mac 执行复查

- VPS 的 Tailscale 地址为 http://100.114.65.125:8793 。Mac 可沿用 http://127.0.0.1:8793 ，该入口通过 SSH 转发到同一个 VPS 数据库。
- VPS 项目位于 `~/project/trackjob`。Web、worker、PostgreSQL 使用 Docker Compose；数据库保存在项目命名卷，截图位于 `.local/evidence`。使用 `docker compose ps` 查看运行状态。备份应同时包含数据库逻辑备份和截图目录。
- Mac 的 `local.trackjob.vps-tunnel` 登录项建立双向 SSH 转发。Mac 可沿用原有 MCP 和浏览器配置；VPS worker 通过专用 Unix socket 及 HMAC 签名将任务派给 Mac Hermes。Mac 离线时网页可继续使用，复查会按既有策略重试。隧道状态可用 `launchctl print gui/$(id -u)/local.trackjob.vps-tunnel` 查看。
- 原 Mac Web 和 worker 登录项已禁用以避免双写。原数据库目录为 `.local/postgres`，切换时的独立备份为 `.local/vps/cutover.dump`。发生回退时应先停止 VPS 写入并同步切换后产生的数据。
- 现有工作台密码见私有文件 `.local/工作台登录.txt`。部署机的 Compose 覆盖配置将网站端口绑定到 Tailscale 网卡，Mac 上的 Hermes Webhook 仍通过本机回环监听。

### 让 Hermes 读取本机浏览器中的申请记录

[本机浏览器 MCP](scripts/portal_mcp.py) 以 stdio 在安装 ego-browser 的机器上运行。它只暴露 `read_application_portal(application_id)`，按申请的公司查询本地可信配置。该配置采用 JSON 对象，每个键为工作台中的公司名，值为经核对的 HTTPS 应聘记录入口。为进程设置 `TRACKJOB_BASE_URL`、`TRACKJOB_TOKEN` 和 `TRACKJOB_PORTALS_FILE`，将其加入 Hermes 路由的工具集。没有配置入口、需登录或页面没有匹配岗位时转人工。补充入口可编辑本机 `.local/portals.json`，下次调用即生效。

### 公网入口与手动更新

VPS 用户服务 `trackjob-public.service` 通过 Cloudflare Quick Tunnel 提供 HTTPS 访问。登录密码沿用工作台密码。隧道进程重启后公网域名会重新分配；在 VPS 上运行以下命令可找到最近一次分配的地址：

```sh
journalctl --user -u trackjob-public.service -o cat | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1
```

打开「投递进度」，选择一条申请，点击「手动更改状态」。使用工作台登录会话时，补充证据为可选项，时间线会记录这次人工确认。Agent 使用访问令牌更新进度时仍须提供依据。

### 前端设计与本地联调

[前端功能设计](docs/frontend/design.md)说明从简历解析、逐块填写到回执核实的页面与数据流。[前端 API 联调手册](docs/frontend/api.md)包含统一登录和旧客户端兼容示例、接口权限、错误处理和独立 Docker Compose 演示环境。前端开发和本机 agy 可以使用虚构数据联调。
