# 实施与验证顺序

1. 在 migrations/versions 中增量创建扫描及复核表。使用测试数据库运行迁移，验证已有工作流与历史申请仍可读取。
2. 在 backend/scans.py 增加生产者写入、操作员读取、停止与复核接口。测试幂等、过期版本、角色校验和已结束任务。
3. 在 local_runner 中复用 library_api；将 scan_progress 接到快照导入与订阅。watch_sources 管理调度和指纹，browser_actions.mjs 与 Mac 连接处理来源工作空间。用同一文件模拟更新和重复读取。
4. 通过 intake.py 产生可复核的结构化预览，调用业务层写入选定行。测试重复导入、缺少依据和没有具体时刻的日期。
5. 前端以 Operations、Sources、Imports 和 Library 实现运行看板、来源管理、导入与合并资料库。使用浏览器验证同一会话、问题跳转、导入结果和手机宽度。
6. 先启动演示 Compose，运行种子与联调脚本。日常 Compose 复用既有数据目录，更新桌面连接和镜像。
