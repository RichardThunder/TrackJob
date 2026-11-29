# 简历建档与自动投递 · 技术设计

以下为设计约定，文末列出已落地接口与实际存储位置。需求编号见 [产品规格](spec.md)，文件与交付顺序见 [实施任务](task.md)，故障场景见 [验收清单](checklist.md)。文中所有身份、版本和回执编号均为虚构样例。

## 1. 运行位置与组件

```mermaid
flowchart LR
    U[用户] --> L[Mac 本机资料页面]
    U --> W[TrackJob React 工作台]
    L --> P[本机资料服务]
    P --> V[(Mac 原件与版本库)]
    W --> A[FastAPI 工作流服务]
    P -->|登记版本摘要| A
    A --> DB[(PostgreSQL)]
    X[Mac 执行器] -->|领取、续期、进度和结果| A
    X -->|按版本取资料| V
    X --> B[公司专属 ego-browser 空间]
    B --> H[招聘网站]
    X --> E[已授权邮箱]
    X -->|脱敏截图| A
    A --> S[(受保护的证据目录)]
    A --> T[既有申请与事件时间线]
    P --> M[模型适配器]
    X --> M
```

工作台与服务端同源，浏览器通过既有会话看队列和管理授权。资料页面由 Mac 回环地址提供，用户在本机打开，页面与本地资料 API 同源。两套页面复用 React 组件，以不同入口构建。本机服务绑定回环地址，验证 Host、Origin 与本地会话，文件选择器将字节传给本机服务。首次启动生成本地登录凭证。远程用户能查看版本摘要及在线状态；本地页面自己向服务端登记摘要，远程网页无需访问本地文件或持有执行器密钥。

执行器在 Mac 主动向服务端领取任务。沿用 TrackJob 的 FastAPI、SQLAlchemy 和前端构建工具；新增持久任务与事务，数据库是任务状态的共同依据。Mac 端保存必须在断线后重放的回报。现有 Hermes 只读复查仍走原队列。新路由分别校验操作者会话或具有明确范围的执行器凭证，现有通用 Bearer 不自动获得创建授权或网页执行权限。

## 2. 从文件到回执的数据交接表

每一行给出发送方、载荷、存储及继续条件。贯穿样例用材料 mat-01、资料 pf-01、岗位 job-17、授权 grant-2、任务 run-9、提交尝试 att-1 表示同一次申请。

| 步骤 | 发送方 → 接收方 | 输入 → 变换 → 输出 | 落点、继续条件与失败处理 |
|---|---|---|---|
| 01 选文件 | 本机页面 → 本机资料服务 | 文件流、用途和学校标识 → 计算摘要和类型 → mat-01 | 临时文件写完后原子移入私有目录；同内容复用原件。上传中断只留下可清理的临时文件。 |
| 02 提正文 | 资料服务 → 文档读取器 | PDF 按页提取文本和表格，缺少可用文本的页做 OCR；DOCX 按段落、表格单元读取；已有 JSON 验证结构并映射既有字段 → 带位置的文本块或事实 | 本地缓存按原件摘要、解析器版本、页号索引。记录未识别页，重试只处理失败页。 |
| 03 建事实 | 读取器 → 模型适配器 → 校验器 | 文本块与允许字段 → 带原文引用的候选事实 → 类型、精度、来源及经历性质校验 | 本地保存事实草稿。既有结构化字段走直接映射。模型返回未定义值、缺少原文或格式不合法的条目进入差异列表。 |
| 04 发布版本 | 本机资料页 → 本地版本库 → 服务端 | 用户更正或已有明确依据 → 不可变版本 pf-01，绑定材料版本与适用范围 → 仅登记版本 ID、摘要、可用材料标识及完整性概况 | 本地事务提交后将待登记记录写入发送队列；服务端离线时保留本地版本。收到确认后可在远端工作台选用。 |
| 05 加入岗位 | 快照读取器／指定链接 → 岗位服务 | 来源、外部职位 ID、详情链接、公司、城市、职责、采集范围 → 规范化 → job-17 与正文摘要 | 复用既有岗位写入，检查每项结果。保存来源游标和运行覆盖范围，失败页下次续读。 |
| 06 做匹配 | Mac 执行器取岗位 → 规则和模型 → 服务端 | 岗位正文、pf-01 中相关经历 → 城市与性质过滤 → 职责匹配、结论、经历字段引用、差距 | 服务端存脱敏候选理由，缓存按岗位正文、资料版本和规则版本索引。来源或资料变化时相应缓存失效。 |
| 07 决定投谁 | 工作台 → 授权与任务服务 | 模式、岗位或范围、账号、渠道、数量、有效期 → grant-2 → 生成 run-9 | 服务端事务检查重复和额度，记录所选版本与附件。仅检索只返回候选。无法判断同岗或名额冲突时返回候选供选择。 |
| 08 领取与预检 | Mac 执行器 ↔ 服务端 → 公司浏览器 | 领取返回 run-9、租约代次、版本引用、岗位与操作类型 → 本机取 mat-01、pf-01 → 打开原空间、核对官方账号历史及名额 | 服务端记录活动写入者；本机记录空间和页面标识。确认已有申请便关联其证据并结束重复任务，释放未用额度。 |
| 09 网站解析 | 执行器 → 网站 → 执行器 | 指定材料字节 → 上传、点解析或等待自动解析 → 页面显示文件名及预填值 | 区分账号附件与本次选中附件。解析未结束先等待可观察结果；站点无解析能力时转入当前可见表单。 |
| 10 区块读写 | 当前弹窗 ↔ 本机执行器 ↔ 版本库 | 区块快照 → 字段映射与差异 → 顺序执行一组修改 → 批量读回实际值及错误 | 含个人数据的动作计划只在本机。页面联动或单个动作失败即停止该批，读取当前块后重算剩余差异。 |
| 11 保存与接手 | 网站 → 本机执行器 → 服务端 → 工作台 | 已保存条目和关键值 → 对比目标 → 区块检查点、脱敏差异、下一步 | 成功后才确认该条，待回报记录可重放。遇到登录或未知必填转待本人处理，在原空间继续前重查列表。 |
| 12 取得提交意图 | 执行器 ↔ 服务端 | 预览核对结果、账号、岗位、已选附件标识、有效授权与租约 → att-1 | 先持久登记提交意图并占用额度，再允许本次持有者发起一次网页点击或一次邮件发送。响应丢失即进入核查。 |
| 13 核实渠道 | 网站／邮箱 → 本机执行器 → 服务端 | 网页回执、同岗官方记录或已发邮件记录 → 提取岗位标识、时间精度、渠道、实际材料、脱敏证据 | 仅已发邮件保持“邮件已发送”。官网无法确认则维持待核实。证据上传有独立幂等标识，失败只重传证据。 |
| 14 更新时间线 | 结果服务 → 既有申请服务 → 工作台／记录导出 | att-1、可核实证据、实际时间及观察时间 → 关联或建立申请与事件 → 刷新看板和导出 | 同一结果事务提交一次。已有申请按身份复用。晚到回执再追加事件，保留先前状态。 |
| 15 日常续办 | 调度入口 → 来源读取器／只读复查 → 工作台 | 来源基线和范围内变更进入步骤 05；只读复查的新证据进入时间线 | 每个来源配置唯一的执行所有者。切换期间旧流程可采集，只有获得该来源执行权的一方可创建自动投递任务。 |

## 3. 对象、位置和约束

| 对象 | 主要字段 | 持久化位置与约束 |
|---|---|---|
| Material、SourceSpan | material_id、sha256、media_type、purpose、school_ref、page／paragraph／JSON path、extractor_version | Mac 私有原件目录及 SQLite。原件和引用位置可复现，跨学校附件按归属匹配。 |
| Fact、ProfileVersion | fact_id、path、value、precision、source_ref、verification、scope、version_id、parent_version、material_ids | Mac。通用与单岗事实有不同 scope。新版本追加，运行中固定版本；更正需指明来源。 |
| ProfileManifest、Match | version_id、device_id、摘要、材料标识；job_id、正文摘要、version_id、policy_revision、结论、依据、差距 | 服务端。字段明文留在本机。组合索引用于复用匹配。 |
| Grant、Run | grant_id、account_ref、模式、job_ids／filters、channels、limit、有效期、revoked_at；run_id、job_id、grant_id、version_id、material_ids、state、lease_epoch、lease_until | 服务端。对账号及规范岗位身份防止重复活动任务；同公司账号只允许一个网页写入租约。按授权事务预留、消费或释放额度。 |
| BlockCheckpoint | run_id、entry_key、block_kind、revision、save_state、可见结果摘要、workspace_ref、next_action | Mac 保留详情，服务端保存最小进度。entry_key 使用本地稳定条目 ID，重复上报同版本幂等。网页临时元素引用不写入恢复数据。 |
| Attempt、Evidence | attempt_id、run_id、channel、state、official_date／time、precision、observed_at、selected_material_ids、delivered_materials、proof_id、application_id | 服务端存结果与受控证据引用。实际递交材料支持 online_profile、附件标识及 unknown，官方日精度与核实时间分字段。每个未决意图只能核查。 |
| 既有 Job、Application、Event、Check | 现有岗位身份、申请 ID、招聘状态、依据、复查任务 | 复用现有表；旧申请的 run_id 允许为空。执行状态独立于初筛、面试等招聘阶段。 |
| 本地待发送记录 | event_key、kind、payload、run_id、sequence、ack | Mac SQLite。先落盘再传输，确认后标记完成。旧租约的延迟观察可作为待核实证据重报，不能作为继续操作的许可。 |

示例为同一条事实在本机解析、执行端使用及服务端查看时的三个投影。

```json
{
  "local_fact": {"fact_id":"edu-2-end","path":"education[edu-2].end","value":"2025-06","precision":"month","source_ref":{"material_id":"mat-01","page":1},"scope":"global"},
  "local_action": {"run_id":"run-9","entry_key":"edu-2","field":"结束月份","value_from":"edu-2-end","op":"fill"},
  "server_checkpoint": {"run_id":"run-9","entry_key":"edu-2","revision":3,"save_state":"verified","verified_fields":4,"next_action":"open_work_history"}
}
```

## 4. 接口契约

以下相对路径，服务端前缀为 `/api/v1`，本机前缀为 `/local/v1`。带副作用的写入接受操作幂等键，同键同载荷返回原结果，同键不同载荷返回 409。响应携带对象 ID、状态及版本。校验错误返回 422 与字段名，权限错误返回 403；错误体不回显个人明文。执行器写操作携带 run_id 与 lease_epoch，过期的操作返回 409。

| 发起方 | 方法与路径 | 核心请求 → 响应 |
|---|---|---|
| 本机页面 | POST /materials，GET /drafts/{id} | multipart 文件与用途 → material_id、draft_id；查询草稿 → 字段、来源、冲突、提取错误 |
| 本机页面 | PATCH /drafts/{id}，POST /drafts/{id}/publish | 基础 revision 与字段改动 → 新草稿版本；发布 → 不可变 version_id、登记状态 |
| Mac 资料服务 | POST /workflow/profiles，GET /workflow/profiles | 脱敏 manifest → 登记确认；工作台读取可用版本清单 |
| 来源与匹配器 | POST /jobs，POST /workflow/matches，GET /workflow/matches | 复用 v1 岗位批量写入；job_id、资料版本、匹配依据及缓存键 → match_id；工作台按范围筛选 |
| 工作台 | POST /workflow/grants，POST /workflow/grants/{id}/revoke | 带渠道与额度的规则或指定清单 → grant_id；撤销 → 生效时间及已进入提交核查的任务 |
| 工作台／受限调度器 | POST /workflow/runs，GET /workflow/runs，GET /workflow/runs/{id} | job_id、grant_id、资料与附件版本 → run_id 或既有记录；详情返回状态、已保存块、阻塞及下一步 |
| 执行器 | POST /workflow/claims，POST /workflow/runs/{id}/renew | device_id、支持渠道 → 任务、操作类型、租约与资料引用，无任务返回 204；续期 → 新截止时间 |
| 执行器／工作台 | PUT /workflow/runs/{id}/blocks/{entry_key}，POST /workflow/runs/{id}/pause，POST /workflow/runs/{id}/resume | 带 revision 的脱敏检查点 → 保存确认；阻塞原因 → 待接手；用户已处理 → 重新领取并核实现场 |
| 执行器 | POST /workflow/runs/{id}/attempts，POST /workflow/evidence，POST /workflow/attempts/{id}/result | 预览摘要、授权及有效租约 → 提交意图；裁剪后的图片和内容摘要 → proof_id；结果及证据 → 状态、application_id |
| 工作台／Mac | GET /applications/{id}，GET /workflow/export | 原有时间线或带稳定事件 ID 的 Markdown 导出。Mac 写入受管区段，通过临时文件替换，保留手写段落 |

授权、撤销和发放执行器凭证由登录用户管理。采集器限岗位和匹配接口，执行器限绑定设备的资料登记及已领取任务。只读复查不可创建授权或提交意图。新增证据写入专用受保护目录，服务端生成文件名；现有 Compose 的证据挂载为只读，实施时为新证据配置独立可写卷、鉴权读取及备份，保留历史路径。

## 5. 一个教育区块的执行时序

```mermaid
sequenceDiagram
    participant X as Mac 执行器
    participant B as 招聘网页
    participant P as 本地资料库
    participant A as 工作流 API
    X->>B: 打开硕士条目并整块读取
    B-->>X: 当前值、标签、可见选项、必填与提示
    X->>P: 按 pf-01 和 edu-2 读取已核实字段
    P-->>X: 目标值与来源
    X->>B: 在一次调用中顺序填写独立字段
    X->>B: 选择会改变学校选项的国家
    B-->>X: 新选项加载完成
    X->>B: 重新定位学校并选择，批量读回
    X->>B: 核对后保存并检查列表
    B-->>X: 已保存的条目摘要
    X->>A: 上报 edu-2 的已核实检查点
```

读回若发现日期格式被网站改变，先按字段语义比较，月份一致可通过，值不同只修正该字段。观察到区块结构变化立即停止剩余动作，丢弃旧引用。模板缓存键使用站点、表单结构指纹和区块类型，值只存字段语义与动作类型。遇到新问题时传当前块和相关已核实事实给模型，输出字段计划经校验后才执行。登录验证或缺个人事实时保存工作空间和条目标识，切换人工。在工作台点击恢复只表示可以重新观察。

## 6. 状态、事务与例外

| 发生的事件 | 原状态 → 新状态 | 原子写入及下一步 |
|---|---|---|
| 新建或领取 | queued → filling | 创建时锁定授权并预留名额。领取时锁定公司账号、递增租约代次。其他写入者只能等待。 |
| 登录、缺值或明确暂停 | filling → needs_user → queued | 写最后核实块与原因，释放活动写租约，保留空间及仍有效的预留。恢复时先查官方记录和已保存区块。 |
| 预览通过 | filling → ready | 写附件选择和预览摘要。页面、版本或目标改变后重新预览。 |
| 取得执行权 | ready → verifying | 单事务复核授权及未决尝试并写 att-1。首次成功响应允许本执行器发出一次动作；同键重放只返回“核查已有意图”。立即动作前再检查本机执行权。 |
| 收到官网证据 | verifying／mail_sent → verified | 关联证据、写一条申请事件、将预留转为已用。若已发邮件已计费用量则不再扣减。 |
| 找到已发邮件 | verifying → mail_sent | 记录消息标识、发送时间和实际附件，消费预留。申请阶段保持 unknown，直到收到明确的招聘方证据。 |
| 超时、旧进程或服务重启 | verifying → verifying | 新领取者只核查同一岗位的官网记录或邮件已发箱。没有记录且站点可能延迟时保留未决，禁止自动再次发送。 |
| 岗位关闭或授权撤销 | queued／filling／ready → closed | 未发出意图时停止并释放预留；已有意图时继续只读核查，已发出的网络请求可能完成。撤销阻止之后的新意图。 |

外部网站和数据库不能共同提交事务。实现侧以“最多发起一次动作、结果可未知”为保证；旧执行器须在失去租约时停止操作，已有意图阻止继任者再点击。对明确证明未提交且旧进程已停止的任务，记录核实依据，重新校验授权后建立新的尝试。额度按 grant 的预留、已用、已释放分别计数，官网名额另在提交前检查。

写回时先把去标识的证据持久化，再在一个服务层事务内处理尝试、额度和既有申请事件；从现有服务抽取接收数据库会话的内部操作，避免嵌套独立事务。既有 `record_application` 对已存在记录可直接返回，更新旧申请时显式追加进度事件。已发邮件或待核实只挂中性事件；官网仅给日期时另存日期与精度，在前端、导出及统计使用真实日，绝不把核实时间补成投递时分。

## 7. 联调样例与适配器选型

下例是一段虚构的消息序列，每个箭头是一条独立请求或响应。日期只精确到日的审批依据随回执保留。数据结构以服务端契约校验，代码示例中的 ID 可由测试夹具固定生成。

```text
工作台 → POST /api/v1/workflow/runs
{"grant_id":"grant-2","job_id":"job-17","account_ref":"acct-demo","profile_version":"pf-01","material_ids":["mat-01"],"idempotency_key":"queue-demo-1"}
服务端 → 201 {"run_id":"run-9","state":"queued","reserved":1}

Mac → POST /api/v1/workflow/claims
{"device_id":"mac-demo","channels":["web"],"idempotency_key":"claim-demo-1"}
服务端 → 200 {"run_id":"run-9","operation":"fill","lease_epoch":7,"lease_until":"2026-11-25T10:01:00Z","profile_version":"pf-01","material_ids":["mat-01"],"job_id":"job-17","account_ref":"acct-demo"}

Mac → PUT /api/v1/workflow/runs/run-9/blocks/edu-2
{"lease_epoch":7,"revision":3,"save_state":"verified","verified_fields":4,"next_action":"open_work_history","idempotency_key":"run-9-edu-2-r3"}
服务端 → 200 {"run_id":"run-9","entry_key":"edu-2","revision":3}

Mac → POST /api/v1/workflow/runs/run-9/attempts
{"lease_epoch":7,"channel":"web","selected_material_ids":["mat-01"],"preview_digest":"demo-preview","idempotency_key":"intent-run-9-1"}
首次响应 → 201 {"attempt_id":"att-1","operation":"submit_once","state":"verifying"}
同键重放 → 200 {"attempt_id":"att-1","operation":"verify_only","state":"verifying"}

Mac → POST /api/v1/workflow/attempts/att-1/result
{"run_id":"run-9","lease_epoch":7,"outcome":"verified","proof_id":"proof-3","official_date":"2026-11-25","precision":"day","observed_at":"2026-11-25T10:00:37Z","delivered_materials":[{"kind":"online_profile"}],"idempotency_key":"result-att-1-proof-3"}
服务端 → 200 {"attempt_id":"att-1","state":"verified","application_id":"app-42"}
```

普通业务写入重放返回原业务结果。领取及提交意图是有期限的动作许可，重放只能返回当前状态；已使用或过期的许可不能因幂等键重获执行权。预览通过的状态由执行器在登记意图前上报，使用 `PUT /workflow/runs/{id}/preview` 发送租约代次、岗位、志愿、选中附件、资料版本、关键字段校验结果及预览摘要，服务端核对并持久化 ready 状态。意图请求的摘要必须与该预览一致。

| 实现位置 | 首选实现及数据传递方式 | 模块间可测契约 |
|---|---|---|
| 文档读取 | Mac Python 用 PyMuPDF 分页提取 PDF，python-docx 处理 DOCX，扫描页栅格化后交 Tesseract 中文与英文识别。记录解析器、OCR 语言及版本。旧式 .doc 提示先转换为 DOCX。 | 同一输入输出带页码或段落位置的文本块；缺 OCR 组件时返回页级待处理，已有文字页可继续。 |
| 语义处理 | 同一模型适配器提供 extract_facts、match_job、map_block 三个结构化操作。首选配置好的本机推理服务；若配置远程服务，按用途过滤字段后再发请求。 | 输入有资料和规则版本，输出有可解析的字段及引用；无法回指来源的值进入待核实。模板命中时 map_block 调用数为零。 |
| 浏览器动作 | Python 执行器调用固定的本机 ego-browser JS 桥接，传递动作类型、当前区块、字段来源和目标。仅执行桥接白名单动作。输入由本机进程私有通道传递，输出为当前块观察或脱敏比对结果。 | 模型给字段映射，执行器生成具体操作；测试桥接可记录批次边界、点击数和保存数。浏览器进程重启后重新定位。 |
| 邮件与恢复 | 本机配置 Gmail OAuth 的发送和查阅已发件能力，令牌放系统钥匙串。按官方收件方生成邮件与附件，在发送前保存唯一 Message-ID。恢复时用该标识、收件人及附件核对已发记录。 | 适配器提供发送一次、查询发送状态、读取匹配回执三个操作。测试适配器在投递成功后可丢弃响应；确实查不到时维持待核实。 |
| 本地与远端恢复 | 本机待发送记录按操作键重传。服务端回报过期时执行器先领取只读核查任务，重新观察网站，再用当前权限上报；工作台打开任务详情即获取持久状态，可在活动期间短轮询刷新。 | Mac 离线期间看板可读取最近检查点。Mac 复联后出现一条经核实的结果，旧网页引用和已发动作均不会被重播。 |

## 8. 故障观察与验收输入

工作台按 run_id 串联服务端事件，按 attempt_id 查提交结果，按 entry_key 查单条经历。记录运行时间、工具调用数、模型调用数、保存与修正次数、资料版本和页面结构指纹。原始截图先在 Mac 裁剪审查；包含不必要敏感区域时使用脱敏证据或可核实的文字回执。模型供应商按本机配置选择，仅传已允许的用途和字段，解析与匹配失败只重试该段。发布前通过相同仿真数据、固定页面行为及可计数的模型替身比较两种填写方法。详细测试输入、故障注入点和预期计数见 [验收清单](checklist.md)。


## 实现中的组件交接

| 上游动作 | 交给下一层的数据 | 落点和恢复方式 |
|---|---|---|
| 本机 React 上传文件 | 文件字节、用途、所属学校 | `POST /local/v1/materials` 交给 `local_runner/profile.py`。原件按内容摘要保存在本机，字段和来源写入本机 SQLite。 |
| 人工核对并发布 | 草稿修订号、字段路径、适用范围、所选材料 | `PATCH /local/v1/drafts/{id}` 后调用 `POST /local/v1/drafts/{id}/publish`。版本按内容确定，本机待同步表向 `POST /api/v1/workflow/profiles` 重发同一份版本清单。 |
| 导入岗位快照 | 岗位编号、正文、来源和与该版本匹配的字段路径 | `local_runner/sources.py` 按岗位和版本计算摘要，更新服务端岗位及 `wf_matches`。正文或资料版本变化时重新匹配。 |
| 工作台授权并排队 | 岗位、授权、渠道、账号、资料版本、附件标识 | `POST /api/v1/workflow/grants`、`POST /api/v1/workflow/runs` 在服务端记录范围并原子预留名额。 |
| Mac 领取并填写 | 运行编号、租约代次、已知检查点、对应岗位 | `POST /api/v1/workflow/claims`。执行器只在本机解析附件标识和字段值。已观察的账号附件与已选材料通过 `PUT …/runs/{id}/browser-context` 上报，保存后以 `PUT …/runs/{id}/blocks/{entry}` 登记条目和核对数量。 |
| 提交并确认 | 预览摘要、一次性提交意图、官方记录或邮件证据 | `PUT …/runs/{id}/preview` 后 `POST …/runs/{id}/attempts`。已有意图的执行器只核实。回报 `POST …/attempts/{attempt_id}/result` 写入任务和既有申请时间线。证据图片经授权读取。 |
| 记录与导出 | 执行状态、官方日期、首次观察时间、证据链接 | 工作台读取 `GET …/runs/{id}`。本机导出器从 `GET /api/v1/workflow/export` 获取记录，按受管区段原子替换 Markdown。 |

表中省略的服务端路径前缀均为 `/api/v1/workflow`。网页和本机资料页面使用独立登录凭据。实际实现采用同步 HTTP 领取配合本机 SQLite 待回报表，数据库负责租约、授权和意图的一致性。真实平台已核对的步骤见 [验收记录](checklist.md)。
