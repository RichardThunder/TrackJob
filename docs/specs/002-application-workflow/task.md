# 简历建档与自动投递 · 实施任务

下列为施工顺序，已落地的代码位置见文末。每项列出依赖、预计修改或新建的文件、操作顺序、交付物和验证入口。路径相对 TrackJob 根目录。“新增”为拟创建的文件。采用独立测试数据库、临时资料目录和虚构用户；每项验证结果按编号填入 [验收清单](checklist.md)。接口字段、示例及流向按 [技术设计](plan.md)。

## T01 固定基线并建立工作流表

**依赖**：既有 TrackJob 可本地启动。**文件**：现有 `backend/models.py`、`backend/requirements.txt`、`backend/app.py`、`backend/worker.py`；新增 `alembic.ini`、`migrations/env.py`、`migrations/versions/001_baseline.py`、`migrations/versions/002_workflow.py`、`backend/tests/test_migrations.py`。

1. 从现有模型建立 v1 基线，记录测试数据库中岗位、申请、事件和证据引用的数量。为已部署库设计结构比对后标记基线的路径；空库直接运行基线迁移。
2. 新增资料摘要、匹配、授权、任务、检查点、提交尝试、结果证据、来源游标、设备凭证与账号执行锁。实现唯一约束、外键和可空的历史关联。把 schema 升级移到启动服务前，避免 Web 和只读 worker 抢建表。
3. 用一条已有申请跑升级、重复启动和查询。空 PostgreSQL、v1 PostgreSQL 副本和 SQLite 各跑一次。验证旧 API 仍能读取旧编号和时间线。
4. **完成依据**：保存迁移前后计数及旧数据查询结果，核对 C12。命令入口为 `python -m alembic upgrade head` 和 `python -m pytest backend/tests/test_migrations.py backend/tests/test_core.py`。

## T02 打通原始材料导入与正文提取

**依赖**：可独立于服务端开发。**文件**：新增 `local_runner/local_api.py`、`local_runner/materials.py`、`local_runner/extract.py`、`local_runner/requirements.txt`、`local_runner/tests/test_extract.py`。

1. 建回环 HTTP 服务、本机会话及私有目录。接收文件流并写临时文件，计算摘要，识别实际类型，成功后原子改名，写入材料索引。锁定文件名的展示用途，存储用系统生成的 ID。
2. 接文本 PDF、逐页 OCR、DOCX 正文和表格读取器。创建统一本地输出，包含材料 ID、页／段落／单元格、文本和识别问题。为扫描页与文字页混合的 PDF 只补提取缺失页。
3. 为既有填表 JSON 单独编写导入器，映射教育、工作与实习、项目、填写规则、来源、单岗偏好和待补信息。引用现有材料索引中的学校归属；无法解析的原字段保存在本机以便复核。
4. **完成依据**：分别导入文字 PDF、扫描 PDF、DOCX 和 JSON。核对相同材料摘要、正文引用位置与失败页重试，运行 `python -m pytest local_runner/tests/test_extract.py`，对应 C01。

## T03 生成、校正并发布 AI 填表资料

**依赖**：T01、T02。**文件**：新增 `local_runner/profile.py`、`local_runner/model_adapter.py`、`local_runner/outbox.py`、`frontend/src/local-profile.tsx`、`frontend/profile.html`、`backend/workflow_api.py`、`backend/workflow_contracts.py`；修改 `frontend/vite.config.ts`、`backend/app.py`。

1. 定义带来源、精度、核实状态、适用范围的事实模型。文本切块后请求模型返回结构化字段，逐项检查来源和值。个人更正优先；冲突保留两份来源，明确当前可用值。相同正文缓存按抽取规则版本失效。
2. 本机页面显示原文和可编辑草稿。对未知必填事实建立待办，其他可用字段继续。点击发布在本地事务生成不可变版本与待同步事件。
3. 实现服务端版本摘要登记及受限设备身份。Mac 用稳定操作键重传，远端工作台列出已同步版本和材料用途；未同步时本机页面显示待同步。
4. **完成依据**：断网发布并重启，恢复后远端只出现一个版本。比较两个版本的年月、冲突及单岗字段，检查传输体无原文件和手机号，对应 C02、C11。

## T04 接岗位来源、规则过滤与匹配

**依赖**：T03。**文件**：新增 `local_runner/sources.py`、`local_runner/matching.py`、`backend/workflow_service.py`、`frontend/src/Candidates.tsx`；修改 `backend/workflow_api.py`、`frontend/src/main.tsx`。

1. 用项目实习僧快照字段结构制作虚构样例。记录来源、查询条件、城市、页码及采集时间。指定链接模式在已有浏览器中读取岗位详情，遇到下架或模糊跳转记录实际结果。
2. 复用岗位批量写入并检查逐项返回。以来源 ID 或规范详情链接取回 job_id。对首次、变化、未变和读取失败分别保存处置结果；当前页存在未处理项时不提前推进持久游标。
3. 用意向条件过滤后读取相关经历，将岗位要求与事实引用一并传给匹配器。存储脱敏理由、差距、资料版本与正文摘要，缓存命中跳过模型。岗位库展示重复、名额和选择入口。
4. **完成依据**：重放两份仅一条职责变化的快照，检查岗位行数与模型计数，用同名不同 ID 和跨城同类岗位验证身份去重与投递规则，对应 C03。

## T05 可撤销授权与任务占位

**依赖**：T04。**文件**：修改 `backend/workflow_contracts.py`、`backend/workflow_api.py`、`backend/workflow_service.py`、`frontend/src/Candidates.tsx`；新增 `backend/tests/test_workflow_grants.py`。

1. 增加授权表单和匹配预览。把指定 ID、范围、渠道、账号、计数上限、到期时间写成有版本的授权，有限名额沿用既有候选选择与志愿规则。
2. 编写事务，新建任务时检查当前授权、重复任务和名额，预留一份配额并绑定资料及附件版本。重复点击复用任务，额度冲突返回原因和可选项。
3. 对撤销、过期、关闭和发现既有申请分别释放未用额度。提交已在途的任务保留核查与预留。调度器只有在符合授权时才能走同一创建入口。
4. **完成依据**：并发请求最后一个名额、重复请求、越权渠道和撤销各跑一次，核对任务、余额和响应，对应 C04、C07。

## T06 建执行器、公司空间与接手界面

**依赖**：T05。**文件**：新增 `local_runner/worker.py`、`local_runner/browser.py`、`local_runner/browser_actions.mjs`、`frontend/src/RunQueue.tsx`；修改 `backend/workflow_api.py`、`backend/workflow_service.py`、`frontend/src/main.tsx`、`frontend/src/style.css`。

1. 实现领取、续期、暂停、恢复及详情。领取时原子竞争公司账号的租约，续期携带代次；队列可显示设备离线和最后检查点。模拟旧进程回报，服务端拒绝过时代次推进任务。
2. 浏览器桥接按安装版 ego-browser 能力定位当前可见网页，保存公司 → 空间映射。启动前核对账号、岗位与现有申请，检测已有草稿。原空间可恢复时优先复用。
3. 上传选定简历并检查文件状态；有解析按钮则点击并等待页面稳定。需用户接手时保留页面，写明当前块及原因；用户操作后从原页面重新观察并核实。
4. **完成依据**：双执行器同时领取、登录过期、原页面已关闭和设备离线分别演练。检查队列状态及接手后无重复上传或新增，对应 C05、C07。

## T07 实现逐块读、理解、批量写、批量核对

**依赖**：T03、T06。**文件**：新增 `local_runner/blocks.py`、`local_runner/adapters/moka.py`、`tests/fixtures/recruitment_form.html`、`local_runner/tests/test_blocks.py`；修改 `local_runner/browser_actions.mjs`。

1. 做可控的本地表单，包含单弹窗、两条教育、国家联动学校、保存后重绘及错误提示。让表单记录每次用户动作、实际保存条目和提交次数。
2. 实现区块读取与结构指纹。按当前条目从本地版本库取值，优先使用已验证映射；未知映射一次给模型当前块，校验其输出的字段身份、来源和允许操作。映射缓存不含个人答案。
3. 将独立且目标明确的字段组成一批，在一次浏览器调用内逐项等待。遇到联动或动作意外即停，丢弃旧元素引用，重读后继续。批量读回区块值、勾选项及错误，修复差异再保存。
4. 对照网站已保存条目确认关键字段，检查点在本机持久化后上传。保存后断线时由条目身份和内容匹配决定跳过、修正或接手。再将同一协议接入 Moka，记录结构差异。
5. **完成依据**：以仿真表单动作日志核对 C06、C07、C13；真实页面验证记录模板覆盖范围。模板漂移的页面走重新观察。

## T08 注册提交意图，核实网页和邮件结果

**依赖**：T05、T07。**文件**：新增 `local_runner/submission.py`、`local_runner/mail.py`、`backend/workflow_evidence.py`、`backend/tests/test_workflow_results.py`；修改 `backend/workflow_api.py`、`backend/workflow_service.py`、`backend/service.py`、`compose.yaml`。

1. 定义最终预览摘要。服务端验证授权、预留及租约后写入意图和唯一 attempt_id。测试首次响应与重放响应的不同行为；有未决意图时执行器进入只读核查分支。
2. 网页通道提交一次，读取回执和对应岗位记录。邮件通道核对授权与官方收件方式，先查既有已发记录，再发送一次，读回消息标识、文件名与实际附件。有发送记录但无招聘方确认时保持 mail_sent。
3. 实现脱敏证据上传、独立可写卷、鉴权读取和回报重放，回执按来源、账号、岗位、时间核对。证据上传失败保留本地待发送记录，避免重新对外提交。
4. 同事务关联旧申请或建立新申请、写事件、更新尝试和额度。区分官方日历日、精确提交时间和观察时间。旧进程或回报乱序不得把新状态倒退。
5. **完成依据**：模拟提交成功后响应丢失、意图响应丢失、回报重复、邮件发送超时、证据上传故障并核对外部发送次数，对应 C08、C09、C10。

## T09 整合时间线、导出与日常调度

**依赖**：T08。**文件**：修改 `frontend/src/main.tsx`、`frontend/src/components.tsx`、`backend/workflow_api.py`；新增 `local_runner/export.py`、`local_runner/schedule.py`、`scripts/run-workflow-local.sh`；补充 `README.md`。

1. 任务详情链接到既有申请时间线，展示文件选择、实际材料、渠道证据、官方时间和待办。已发邮件和待核实有独立筛选条件。按授权检查证据访问。
2. 用稳定事件 ID 生成 Markdown，在工作区仅更新受管区段。手写区段、已有截图目录保留。相同输入重复导出应产生相同内容。
3. 调度读取已配置来源，从成功游标继续。与现有日常任务切换时先仅观察结果，再移交唯一执行权。记录首次基线、实际覆盖和来源变更；已在途任务仍由原执行方完成核查。
4. **完成依据**：用旧申请和新申请各一条验证详情、导出、统计与只读复查；模拟来源两次运行，检查新增数量与状态，对应 C03、C10、C12。

## T10 端到端演练与首个平台验收

**依赖**：T01 至 T09。**文件**：新增 `tests/e2e/test_application_workflow.py`、`tests/fixtures/workflow/`。验收记录写入本次测试输出目录，使用脱敏数据。

1. 启动独立数据库、FastAPI、两个 React 入口、本地执行器、仿真招聘页和测试邮箱。载入学士与硕士样例，运行正常路径，再逐一打开失败开关。
2. 按 [验收清单](checklist.md) 核对数据库、浏览器动作日志、工作台截图和导出文件。强制关闭再恢复服务和执行器，比较恢复前后各对象数量。
3. 固定同一组数据，分别以逐字段模式与分块模式运行，保存参数和工具、模型计数。然后在具有相应访问权限的实际平台核实适配；仅对授权覆盖的实际目标执行对外提交。
4. **完成依据**：运行前端构建、后端回归及端到端场景。分开记录仿真通过、实际页面已核对、真实申请有回执这三种证据，逐项回填 C01 至 C14。


## 实现索引

| 任务 | 当前代码位置 | 复验入口 |
|---|---|---|
| T01、T05 | `migrations/versions/`、`backend/migrate.py`、`backend/workflow_{models,contracts,api}.py` | 在空库及 v1 测试库启动，检查迁移、额度与过期租约。 |
| T02、T03 | `local_runner/{profile,storage,model_adapter,local_api,client}.py`、`frontend/src/local-profile.tsx` | 导入、核对、发布，重启后读取历史版本。 |
| T04 | `local_runner/sources.py`、`local_runner/adapters/moka.py` | 重复导入同一来源，然后修改职责并重新导入。 |
| T06、T07 | `local_runner/{worker,browser,blocks,targets}.py`、`local_runner/browser_actions.mjs`、`frontend/src/Workflow.tsx` | 在公司空间中保存第二条经历后终止并恢复。 |
| T08、T09 | `local_runner/{worker,mail,export}.py`、`backend/{workflow_api,service}.py` | 模拟官网响应丢失、邮件迟到确认、重复导出和旧记录复查。 |
| T10 | `tests/{test_workflow,workflow_scenarios,bench_blocks}.py`、`tests/fixtures/recruitment_form.html`、`scripts/run-workflow-local.sh` | 按 [验收清单](checklist.md) 的命令分别运行数据库、浏览器和工作台测试。 |
