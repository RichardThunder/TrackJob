# Docker 工作台、Mac 浏览器与模型连接

## 当前代码提供的基础

工作台 Web、资料库与执行器已经由 Compose 管理，使用 SQLite。Mac 通过 launchd 启动桌面连接，监听回环端口 18793；Docker 通过 host.docker.internal 和设备凭据请求固定动作。申请状态、表单区块和提交尝试已有持久化记录。工作台已经挂载带认证的 /mcp，提供岗位查询、岗位写入与申请进度等工具。[Compose](../../../docker/local/compose.yaml) · [Mac 桌面连接](../../../docker/local/mac_bridge.py) · [工作台及 MCP 工具](../../../backend/app.py) · [执行器](../../../local_runner/worker.py)

模型调用集中在 local_runner/model_adapter.py 的 ask，已经有 extract、intake、match、map 四类调用。当前适配器统一请求 /chat/completions，从环境变量读取模型名，intake 可单独指定地址。岗位与历史导入共用 intake，来源网页解析也使用它。工作台尚缺按任务切换模型的持久化设置。[模型适配器](../../../local_runner/model_adapter.py) · [导入流程](../../../local_runner/intake.py) · [来源调度](../../../local_runner/watch_sources.py)

## 目标组件

```mermaid
flowchart LR
    UI["工作台"] --> W["Docker · FastAPI / 工作流"]
    C["Mac · 原生 Codex / Claude Code"] -->|"TrackJob MCP 凭据"| W
    W --> D[("SQLite · 任务、区块、证据")]
    W --> R["任务执行器 / 模型选择"]
    R -->|"公开资源、标准字段、缓存"| V["业务校验"]
    R -->|"连接 ID、模型、最少输入"| M["推理适配器"]
    M --> L["Mac · 本机模型"]
    M --> A["云 API · 使用 API Key"]
    M --> O["Mac · 当前用户的 OAuth 连接"]
    O --> P["提供方官方推理接口"]
    M -->|"结构化结果"| V
    V --> W
    R -->|"读块、填写、保存、读回"| B["Mac · 桌面连接"]
    B --> E["ego-browser · 公司或信息源空间"]
```

模型选择是现有调用入口内的一个模块。定时器、任务租约、浏览器动作和数据库提交仍有各自明确的执行者。Mac 上复用现有桌面进程，为 OAuth 请求和浏览器请求分配不同权限。日常版的 Docker 和桌面进程在同一台 Mac。仅桌面连接掉线时，容器仍可处理公开资源与可达的模型服务；整机休眠或关机时，定时任务要到唤醒后才能处理到期项。若以后要求 Mac 关机时也持续采集，可把调度与公开资源采集部署到 VPS，由 Mac 上线后主动领取依赖登录态的任务。

## 连接、选择与接口

| 拟新增的记录或接口 | 数据与语义 |
| --- | --- |
| model_connections | 存储 ID、显示名、协议、服务地址、运行位置、认证类型、凭据引用、支持的能力、配置版本和启停状态。Mac OAuth 连接绑定设备。密钥放 Docker secret 或 Mac 钥匙串；长期 OAuth 凭据留在负责认证的宿主机 |
| model_routes | 任务类型、默认连接、模型标识、允许发送的数据类别、可选备用连接及版本。岗位导入、历史导入、网站提取可选择不同路由，底层继续共享 intake 解析代码 |
| model_calls | 关联 run、scan 或 import ID 与执行步骤，记录模型、连接版本、耗时、结果分类、可得的用量。敏感原文沿用本地资料库的权限和保留策略；常规日志记录摘要与计数 |
| GET/POST /api/v1/model-connections、POST /api/v1/model-connections/{id}/test | 在本机工作台的操作员会话中管理连接。测试用虚构的一条岗位记录验证指定模型能输出通过校验的 JSON；只列出模型或验证登录是单独的状态 |
| GET/PUT /api/v1/model-routes/{operation} | 查看及保存各类任务的默认选项。后台校验协议、能力、数据范围，以及任务是否允许后台运行。并发保存使用版本检查 |
| 推理请求与响应 | 输入为业务任务 ID、步骤、连接及版本、模型 ID、提示模板版本、输出结构版本、最少输入与期限。响应为经解析的数据、实际模型标识、提供方请求 ID 与可用的用量 |

以上为拟议契约。业务调用根据字段结构先尝试固定规则。确需模型时，显式的本次任务选择优先于任务默认设置，旧环境变量作为迁移时的初始连接。创建任务时保存选择快照。操作员在运行中换模型时，于下一个尚未执行的步骤切换并记一条事件。预览缓存包含输入、模型或已解析版本、连接修订、提示与输出结构版本；岗位身份、申请事件和已核实区块使用原有业务标识。用同一原文比较两个模型可得到两份预览，确认入库仍按同一岗位去重。

## 三条实际数据流

1. **定时来源和历史导入。** 调度器读取 URL、JSON 或浏览器可见区域；历史导入由用户上传或粘贴。标准记录按规则解析。遇到非标准文本，执行器以岗位、历史或网页提取路由发送分段内容，模型返回结构化行，服务端核对公司、岗位、日期与原文依据。来源按指纹增量入库，历史导入仍由用户勾选后入库。扫描 ID 和导入 ID 可追溯到对应的模型调用。
2. **首次简历与分块投递。** 上传文件在资料库提取文本，按简历解析路由提取事实并关联原文。用户核对发布资料版本。官网表单由执行器一次读一个可编辑区块；优先采用模板和已核实映射。需要模型时发字段标签、选项与资料键名，具体值从已发布的本机资料版本中取得。执行器批量填写并读回；联动字段稳定后重新读当前块。确认保存后才进入下一块。模型输出须映射到本次读到的控件和资料键。
3. **在原生客户端使用本机账号。** 用户在 Codex 或 Claude Code 请求处理 TrackJob 任务，客户端用本人已登录的账号推理，通过本地 HTTP MCP 入口（http://127.0.0.1:18790/mcp/）携独立的 TrackJob Bearer 凭据查询岗位或记录结果。对“处理指定导入批次”这类操作，增加批次范围的领取、预览回传工具，业务端检查任务归属和修订号，复用网页的入库确认。投递执行与授权仍在工作流中完成。等待外部客户端的工作显示为「等待客户端领取」。

## OAuth 与 API 的实现选择

- **ChatGPT。** 用户在 Codex 内使用时，认证生命周期由原生 Codex 管理。TrackJob 工作台内使用订阅额度时，选用专属应用授权。Mac 首次产生稳定的主机 ID，启动回环回调，用系统浏览器完成 PKCE 授权，核验 state、nonce、身份与实际获授的推理权限。Mac 保存本应用的凭据、串行刷新，并调用官方 Responses API。按预览要求流式接收并以完成事件结算，输出通过本地结构校验后交回执行器。可用模型以实际账号测试为准。既有 Codex 登录仅说明原生客户端可用。[注册与登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) · [预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- **Claude。** 个人订阅接入采用用户主动操作原版 Claude Code，再通过 MCP 调用 TrackJob。应用内定时推理使用 Anthropic Messages API。希望个人本地脚本使用 OAuth 时，可另建「Claude Console」连接，由 Mac 官方 SDK 读取 ant CLI 的 Console 工作区登录；界面标明 API 工作区计费。原版 Claude Code 的账号认证信息由该客户端管理。[Claude Code 凭据使用](https://code.claude.com/docs/en/legal-and-compliance) · [Claude API 认证](https://platform.claude.com/docs/en/manage-claude/authentication)
- **本地与云 API。** 本地兼容服务继续使用现有 Chat Completions 请求。OpenAI 与 Anthropic 分别使用对应的协议适配器，将模型结果转为同一个业务结构；探测每个模型实际支持的结构化输出能力。以「公开岗位」「本人简历及历史记录」「字段标签和资料键名」控制出站数据。登录发生在 Mac 的云账号仍显示为云端推理。
- **故障处理。** 设备离线只影响依赖设备的步骤。模型限流记录可重试时间；授权过期进入问题中心；无效 JSON 或无依据的事实回到校验步骤。备用连接须符合原任务的数据范围和额度授权。浏览器保存或最终提交后发生超时，先回原空间核实页面和回执，沿用原提交尝试。模型重试不能触发第二次投递。
