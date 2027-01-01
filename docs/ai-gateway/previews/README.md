# TakoAPI 原型画面索引

[回到设计总览](../README.md)　/　[并排评审](../review.html)　/　[操作原型](../prototype/index.html)　/　[查看参考](../references/README.md)

下列 33 组、66 张画面来自本地设计原型。桌面视口 1,440 × 960，手机视口 390 × 844。目标和账目均为模拟数据。第一列直达本地原型的相关页，弹窗和调用结果需要执行对应操作。自托管、技能和发布页面用于说明入口分工，完整交互以[原能力矩阵](../03-continuity.md)为准。

| 评审项 | 桌面 | 移动 | 重点 |
| --- | --- | --- | --- |
| [目标版首页](../prototype/index.html#home) | [桌面图](1440-home.webp) | [移动图](390-home.webp) | 首屏层级、接入地址、密钥、目录和请求路径 |
| [过渡版首页](../prototype/index.html#transition) | [桌面图](1440-transition.webp) | [移动图](390-transition.webp) | 检查没有原生模型供给的呈现 |
| [完整首页](../prototype/index.html#home) | [桌面图](1440-long.webp) | [移动图](390-long.webp) | 服务、价格、社区和 FAQ 的顺序 |
| [免费试调](../prototype/index.html#trial) | [桌面图](1440-trial.webp) | [移动图](390-trial.webp) | 明确创建密钥与免费发送的操作，提交前可编辑消息 |
| [试调完成](../prototype/index.html#trial) | [桌面图](1440-trialresult.webp) | [移动图](390-trialresult.webp) | 核对请求 ID 与平台零扣费 |
| [API 目录](../prototype/index.html#catalog) | [桌面图](1440-catalog.webp) | [移动图](390-catalog.webp) | 可调用对象、筛选与单位 |
| [筛选无结果](../prototype/index.html#catalog) | [桌面图](1440-empty.webp) | [移动图](390-empty.webp) | 保留检索条件并提供一键清空 |
| [全站搜索](../prototype/index.html#home) | [桌面图](1440-search.webp) | [移动图](390-search.webp) | 按 ⌘/Ctrl K 搜索服务和资源 |
| [服务详情](../prototype/index.html#detail/swift) | [桌面图](1440-detail.webp) | [移动图](390-detail.webp) | 目标 ID、协议、报价与可复制代码 |
| [价格与估算](../prototype/index.html#pricing/swift) | [桌面图](1440-pricing.webp) | [移动图](390-pricing.webp) | 输入输出拆分、演示月费与按次价目 |
| [调试台](../prototype/index.html#play/swift) | [桌面图](1440-play.webp) | [移动图](390-play.webp) | 请求输入和响应空态 |
| [调试 · 200](../prototype/index.html#play/swift) | [桌面图](1440-play200.webp) | [移动图](390-play200.webp) | 模拟成功，从请求 ID 进入记录 |
| [调试 · 402](../prototype/index.html#play/swift) | [桌面图](1440-play402.webp) | [移动图](390-play402.webp) | 示例余额不足，回到账单 |
| [调试 · 429](../prototype/index.html#play/swift) | [桌面图](1440-play429.webp) | [移动图](390-play429.webp) | 示例限流，不自动重发 |
| [调试 · 502](../prototype/index.html#play/swift) | [桌面图](1440-play502.webp) | [移动图](390-play502.webp) | 上游失败时通过请求 ID 查看日志 |
| [工作区概览](../prototype/index.html#console) | [桌面图](1440-console.webp) | [移动图](390-console.webp) | 余额、请求、扣费、首调与近期记录 |
| [密钥空态](../prototype/index.html#keys) | [桌面图](1440-keys.webp) | [移动图](390-keys.webp) | 新建和管理入口 |
| [一次性展示](../prototype/index.html#keys) | [桌面图](1440-keydialog.webp) | [移动图](390-keydialog.webp) | 在密钥页选择创建，查看无权限的演示占位符 |
| [密钥可用](../prototype/index.html#keys) | [桌面图](1440-keyactive.webp) | [移动图](390-keyactive.webp) | 只展示前缀，状态与撤销操作不需要横向滚动 |
| [用量分析](../prototype/index.html#usage) | [桌面图](1440-usage.webp) | [移动图](390-usage.webp) | 按服务划分成功和失败，点击查看日志 |
| [请求日志](../prototype/index.html#logs) | [桌面图](1440-logs.webp) | [移动图](390-logs.webp) | 检索 ID、目标或状态 |
| [日志详情](../prototype/index.html#logs) | [桌面图](1440-logdialog.webp) | [移动图](390-logdialog.webp) | 点击一条记录，查看用量与费用 |
| [账单与余额](../prototype/index.html#billing) | [桌面图](1440-billing.webp) | [移动图](390-billing.webp) | 平台借记与充值分开展示 |
| [社区资源](../prototype/index.html#market) | [桌面图](1440-market.webp) | [移动图](390-market.webp) | 保留原产品能力的六个分区 |
| [智能体](../prototype/index.html#agents) | [桌面图](1440-agents.webp) | [移动图](390-agents.webp) | 托管 Agent 入口示意，原混合市集仍保留 |
| [开源项目](../prototype/index.html#projects) | [桌面图](1440-projects.webp) | [移动图](390-projects.webp) | 查看源码和部署说明 |
| [Skills](../prototype/index.html#skills) | [桌面图](1440-skills.webp) | [移动图](390-skills.webp) | 本地安装入口 |
| [场景](../prototype/index.html#scenarios) | [桌面图](1440-scenarios.webp) | [移动图](390-scenarios.webp) | 从使用任务选择对应能力 |
| [发布与提交](../prototype/index.html#publish) | [桌面图](1440-publish.webp) | [移动图](390-publish.webp) | Agent / Skill 两条提交路径 |
| [快速开始](../prototype/index.html#docs) | [桌面图](1440-docs.webp) | [移动图](390-docs.webp) | 步骤与示例并列 |
| [认证说明](../prototype/index.html#auth) | [桌面图](1440-auth.webp) | [移动图](390-auth.webp) | 网关密钥与环境变量 |
| [错误与限流](../prototype/index.html#errors) | [桌面图](1440-errors.webp) | [移动图](390-errors.webp) | 错误解释与下一步操作 |
| [工具接入](../prototype/index.html#install) | [桌面图](1440-install.webp) | [移动图](390-install.webp) | MCP、安装与验证 |
