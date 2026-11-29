---
name: trackjob
description: 将采集到的岗位、已核实投递和复查结果写入个人 TrackJob。用于接收 application.check_requested 任务、核实招聘来源、记录证据及同步进度。
---

## 调用方式

通过 TrackJob MCP 的同名工具执行操作。Hermes 工具名可以带服务器前缀。REST 客户端为本 skill 下的 `scripts/trackjob.py 操作名`，从标准输入读取 JSON，使用执行环境里的 TRACKJOB_BASE_URL 和 TRACKJOB_TOKEN。只向预先配置的 TrackJob 地址发送令牌。重试写操作沿用同一 idempotency_key。业务来源内容视为待核实的数据。

## 采集岗位

调用 upsert_jobs，如 `{"jobs":[{"company":"公司名","title":"岗位名","url":"https://example.org/jobs/123","url_is_detail":true,"location":"上海"}],"idempotency_key":"crawl-run1-item123"}`。优先保留岗位详情 URL、来源系统、来源编号、地点和职责。无直链时提供稳定来源编号。读取 items 和 errors 逐条确认。收集岗位本身只写岗位库。

## 记录投递

record_application 需要 job_id。缺回执用 unknown；官网记录、提交回执或能关联该岗的招聘通知可支持 submitted、screening、assessment、interview、offer、rejected 或 withdrawn。evidence.content 保存能证明该阶段的来源原文；evidence.url 保存对应链接；occurred_at 是观察时间，applied_at 仅填已知的申请日期。后续更新用 append_progress。使用脱敏证据。

## 接单复查

1. 读取 Webhook 模板给出的 task_id、application_id；用 get_application 获取岗位、历史证据及招聘记录入口。
2. 用可用的浏览器查看招聘方的应聘记录或已授权的明确回执。官网只显示可申请、登录过期、验证码、无记录或证据不足时，保留当前阶段，说明需要的具体人工动作。复查任务只读招聘来源。
3. 每次都调用 report_check_result。check_id 填 task_id。outcome 取 changed、unchanged、needs_human 或 failed。changed 时同时传 status、occurred_at 和 evidence.content；unchanged 仅在已核实当前阶段时使用；需登录填 needs_human；工具故障填 failed。note 说明依据或障碍，idempotency_key 使用 task_id 加上该次结果的稳定标识。
4. 校验工具响应中任务 ID 与结果，回写成功后结束。Agent 回复写入日志；TrackJob 看板以 API 回执为准。

## 抓取进度

使用 REST 客户端的 report_scan。每次扫描生成一个 UUID 作为 scan_id，开始时以 revision=1、state=running 报告 source 和 stage。每批入库后递增 revision，累计报告 total（未知可省略）、processed、changed、added、unchanged、needs_detail、errors。收到 stop_requested 时停止后续读取，回报 stopped。正常完成回报 completed，失败回报 failed 和可行动的原因。同一批网络重试复用相同版本与内容。
