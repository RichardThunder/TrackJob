# 本地浏览器与多模型接入

状态为架构提案。目标部署是个人 Mac 上的 TrackJob，Docker Compose 运行工作台与任务执行器，macOS 当前登录用户运行 ego-browser。实施顺序、组件接口与验收场景分别见 [task.md](task.md)、[plan.md](plan.md)、[checklist.md](checklist.md)。

## 用户可以做什么

- 在「模型连接」添加本机模型或云 API，测试后按任务选模型。简历解析、岗位导入、历史投递、岗位匹配和表单字段映射分别设置。一个已保存的授权范围可以用于后续同类任务。
- 从本人使用的 Codex 或 Claude Code 会话操作 TrackJob。客户端管理自己的登录，工作台签发访问项目的凭据，写入的岗位与进度进入同一看板。
- 选择云端模型前看到数据范围、提供方及额度来源。工作台保留独立的账号密码登录。连接状态区分客户端已安装、账号已登录、模型已通过测试，以及任务等待重新授权。
- 抓取或投递必须访问登录网页时，Mac 打开对应信息源或公司的工作空间。验证码和网页登录在原空间完成。恢复依赖任务检查点及页面读回。
- 看板显示任务在哪台设备、用什么模型、完成了哪个区块，以及离线、配额、模型输出不合格或缺少事实等暂停原因。同一表单同时只处理一个块。

## 接入方式与适用范围

| 用户拥有的凭据或服务 | 谁调用模型 | 适用任务 |
| --- | --- | --- |
| LM Studio 等本机兼容服务 | Docker 执行器调用宿主机推理服务 | 私人简历、历史文本、定时采集。当前版本已有兼容接口 |
| OpenAI、Anthropic 或兼容服务的 API Key | 执行器按提供方协议调用。凭据按连接单独配置 | 交互任务和无人值守任务，可按操作授权数据范围 |
| 本机 Codex 的 ChatGPT 登录 | 用户在 Codex 中发起任务，Codex 通过 TrackJob 的 MCP 工具读写业务信息 | 个人交互式使用，可复用原生客户端登录。[Codex 认证](https://developers.openai.com/codex/auth) |
| TrackJob 自己的 ChatGPT 授权 | 对符合预览适用范围的部署，Mac 完成应用专属授权后向 Responses API 推理 | 工作台内发起的合资格请求。需分别验证部署资格、模型权限和应用授权。官方文档面向开源及本地托管场景，收费或远程托管产品有单独接入路径。[计划额度接入](https://developers.openai.com/siwc/token-sharing-open-source) |
| 本机 Claude Code 的 Claude 订阅登录 | 用户在原版 Claude Code 发起任务，Claude Code 调用 TrackJob MCP | 个人客户端工作流。面向用户的 TrackJob 后台推理走 Claude API 凭据。[Anthropic 凭据使用说明](https://code.claude.com/docs/en/legal-and-compliance) · [Claude Code MCP](https://code.claude.com/docs/en/mcp) |
| Claude Console 的本机 OAuth | 用户用官方 ant CLI 登录自己的 Console 工作区，本地 SDK 使用这份工作区身份 | 本机开发及本人发起的脚本，按 API 工作区计费。长期后台服务采用 API Key 或适用的工作负载身份。[Claude API 认证](https://platform.claude.com/docs/en/manage-claude/authentication) |

## 交付边界

第一阶段覆盖本机 Compose、现有 HTTP 模型和两种云 API 协议，优先打通已有工具入口与任务设置。第二阶段加入应用专属 ChatGPT 授权及可选的 Claude Console 本机接入。多用户托管、跨设备调度与薪资等业务规则另行设计。既有工作台数据、个人浏览器登录态与模型服务的账户各自独立管理。
