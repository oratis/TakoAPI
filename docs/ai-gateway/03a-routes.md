# 03a · 现有路由逐项清单

[总览](README.md)　/　[能力保留](03-continuity.md)　/　[新增路由](06-implementation.md)　/　[验收](05-delivery.md)

基于 `33e45bf4f` 的 `src/app`，共 32 个 `page.tsx`、64 个 `route.ts`。点路径可看对应代码。页面省略 `[locale]`，接口保留原路径。方法仅列显式导出。最后一列是迁移时需验证的行为，尚未执行生产请求。框架元数据、静态资源、安装包和脚本另见保留矩阵。

## 站点页面（32）

| 路径与源码 | 类型或方法 | 迁移核对项 |
| --- | --- | --- |
| [`/[...rest]`](../../src/app/%5Blocale%5D/%5B...rest%5D/page.tsx) | 页面 | 不存在的本地化路径继续返回未找到状态，不回退首页 |
| [`/admin/agents`](../../src/app/%5Blocale%5D/admin/agents/page.tsx) | 页面 | 审核托管服务或项目并记录变更 |
| [`/admin/categories`](../../src/app/%5Blocale%5D/admin/categories/page.tsx) | 页面 | 分类维护及关联约束 |
| [`/admin/logs`](../../src/app/%5Blocale%5D/admin/logs/page.tsx) | 页面 | 操作日志和筛选 |
| [`/admin`](../../src/app/%5Blocale%5D/admin/page.tsx) | 页面 | 管理员统计、导航和权限 |
| [`/admin/skills`](../../src/app/%5Blocale%5D/admin/skills/page.tsx) | 页面 | 单条审核、批量操作、失败与拒绝原因 |
| [`/admin/users`](../../src/app/%5Blocale%5D/admin/users/page.tsx) | 页面 | 角色与人工余额调整 |
| [`/agents/[slug]`](../../src/app/%5Blocale%5D/agents/%5Bslug%5D/page.tsx) | 页面 | 按 HOSTED 和 PROJECT 区分接入与自托管，保留互动 |
| [`/agents`](../../src/app/%5Blocale%5D/agents/page.tsx) | 页面 | 保留混合目录、kind、原分页及分享链接 |
| [`/auth/forgot`](../../src/app/%5Blocale%5D/auth/forgot/page.tsx) | 页面 | 缺失账号与已知账号都给安全提示 |
| [`/auth/reset`](../../src/app/%5Blocale%5D/auth/reset/page.tsx) | 页面 | 有效、过期、已使用的链接分开处理 |
| [`/auth/signin`](../../src/app/%5Blocale%5D/auth/signin/page.tsx) | 页面 | 凭证与可用的第三方登录，校验回跳 |
| [`/auth/signup`](../../src/app/%5Blocale%5D/auth/signup/page.tsx) | 页面 | 注册、错误与验证提示 |
| [`/badge`](../../src/app/%5Blocale%5D/badge/page.tsx) | 页面 | 徽章预览与嵌入 |
| [`/blog/[slug]`](../../src/app/%5Blocale%5D/blog/%5Bslug%5D/page.tsx) | 页面 | 文章内容、元数据和分享地址 |
| [`/blog`](../../src/app/%5Blocale%5D/blog/page.tsx) | 页面 | 已发布内容列表和翻页 |
| [`/bookmarks`](../../src/app/%5Blocale%5D/bookmarks/page.tsx) | 页面 | 已有 Agent 收藏。增加技能分组时沿用原数据 |
| [`/dashboard`](../../src/app/%5Blocale%5D/dashboard/page.tsx) | 页面 | 概览、密钥、首调、用量、账本、充值回跳 |
| [`/docs`](../../src/app/%5Blocale%5D/docs/page.tsx) | 页面 | 旧文档锚点及示例，增加模型分支 |
| [`/install`](../../src/app/%5Blocale%5D/install/page.tsx) | 页面 | 接入、验证和卸载 |
| [`/`](../../src/app/%5Blocale%5D/page.tsx) | 页面 | 新增网关首屏，保留六个生态分区和旧链接 |
| [`/privacy`](../../src/app/%5Blocale%5D/privacy/page.tsx) | 页面 | 隐私披露，新增计量字段时同步更新 |
| [`/profile`](../../src/app/%5Blocale%5D/profile/page.tsx) | 页面 | 我的 Agent、我的 Skills、状态与数量 |
| [`/refunds`](../../src/app/%5Blocale%5D/refunds/page.tsx) | 页面 | 退款规则与原站点链接 |
| [`/scenarios/[slug]`](../../src/app/%5Blocale%5D/scenarios/%5Bslug%5D/page.tsx) | 页面 | 原场景及相关可用资源 |
| [`/scenarios`](../../src/app/%5Blocale%5D/scenarios/page.tsx) | 页面 | 场景列表、统计和跳转 |
| [`/skills/[slug]`](../../src/app/%5Blocale%5D/skills/%5Bslug%5D/page.tsx) | 页面 | 详情、安装、互动，非公开记录检查所有权 |
| [`/skills`](../../src/app/%5Blocale%5D/skills/page.tsx) | 页面 | 原类别、编程助手、来源与排序条件 |
| [`/submit-agent`](../../src/app/%5Blocale%5D/submit-agent/page.tsx) | 页面 | AgentCard 验证、预览、手填与价格 |
| [`/submit`](../../src/app/%5Blocale%5D/submit/page.tsx) | 页面 | Skill 导入、手填和审核反馈 |
| [`/terms`](../../src/app/%5Blocale%5D/terms/page.tsx) | 页面 | 服务条款及引用链接 |
| [`/trending`](../../src/app/%5Blocale%5D/trending/page.tsx) | 页面 | 榜单指标来源和旧 popular 别名 |

## 发现、互动与发布（19）

| 路径与源码 | 类型或方法 | 迁移核对项 |
| --- | --- | --- |
| [`/api/agent`](../../src/app/api/agent/route.ts) | GET | Markdown / JSON 技能目录、搜索、分页 |
| [`/api/agents/[slug]/bookmark`](../../src/app/api/agents/%5Bslug%5D/bookmark/route.ts) | GET · POST | 读取与切换当前用户的收藏 |
| [`/api/agents/[slug]/rating`](../../src/app/api/agents/%5Bslug%5D/rating/route.ts) | GET · POST · DELETE | 显示、提交与取消评分 |
| [`/api/agents/[slug]`](../../src/app/api/agents/%5Bslug%5D/route.ts) | GET | 保留公开字段与未找到语义 |
| [`/api/agents`](../../src/app/api/agents/route.ts) | GET | 原筛选组合、健康过滤、分页与可见性 |
| [`/api/agents/submit`](../../src/app/api/agents/submit/route.ts) | POST | 发布鉴权、来源校验、审核状态 |
| [`/api/agents/validate-card`](../../src/app/api/agents/validate-card/route.ts) | POST | 卡片校验、错误提示、网络访问约束 |
| [`/api/badge/[slug]`](../../src/app/api/badge/%5Bslug%5D/route.ts) | GET | 已嵌入的徽章 URL、图片响应及缓存 |
| [`/api/categories`](../../src/app/api/categories/route.ts) | GET | 分类和关联数量 |
| [`/api/registry`](../../src/app/api/registry/route.ts) | GET | Markdown / JSON Agent 目录，托管服务优先、总数与收款信息 |
| [`/api/skills/[id]/bookmark`](../../src/app/api/skills/%5Bid%5D/bookmark/route.ts) | GET · POST | 技能收藏与用户隔离 |
| [`/api/skills/[id]/like`](../../src/app/api/skills/%5Bid%5D/like/route.ts) | GET · POST | 点赞状态与计数 |
| [`/api/skills/[id]/rating`](../../src/app/api/skills/%5Bid%5D/rating/route.ts) | GET · POST · DELETE | 评分、评论和撤回 |
| [`/api/skills/[id]`](../../src/app/api/skills/%5Bid%5D/route.ts) | GET | 原详情字段和可见性检查 |
| [`/api/skills/[id]/view`](../../src/app/api/skills/%5Bid%5D/view/route.ts) | POST | 计数及原有去重限制 |
| [`/api/skills/auto-fill`](../../src/app/api/skills/auto-fill/route.ts) | POST | 从允许的来源提取草稿，失败可手填 |
| [`/api/skills`](../../src/app/api/skills/route.ts) | GET | 列表和 API 筛选契约 |
| [`/api/skills/search`](../../src/app/api/skills/search/route.ts) | GET | 检索响应、排名和分页 |
| [`/api/skills/submit`](../../src/app/api/skills/submit/route.ts) | POST | 技能提交与审核 |

## 身份与个人资源（7）

| 路径与源码 | 类型或方法 | 迁移核对项 |
| --- | --- | --- |
| [`/api/auth/[...nextauth]`](../../src/app/api/auth/%5B...nextauth%5D/route.ts) | GET · POST | 保留现有认证提供方、会话与回调 |
| [`/api/auth/forgot`](../../src/app/api/auth/forgot/route.ts) | POST | 限流、邮件及不泄露账号存在性 |
| [`/api/auth/register`](../../src/app/api/auth/register/route.ts) | POST | 普通和程序化注册两种契约 |
| [`/api/auth/reset`](../../src/app/api/auth/reset/route.ts) | POST | 重置令牌时效与单次使用 |
| [`/api/auth/verify`](../../src/app/api/auth/verify/route.ts) | GET | 邮箱验证与安全回跳 |
| [`/api/user/agents`](../../src/app/api/user/agents/route.ts) | GET | 仅返回当前身份的提交及审核状态 |
| [`/api/user/skills`](../../src/app/api/user/skills/route.ts) | GET | 仅返回当前身份的技能提交及审核状态 |

## 网关、计量与支付（14）

| 路径与源码 | 类型或方法 | 迁移核对项 |
| --- | --- | --- |
| [`/api/billing/refund`](../../src/app/api/billing/refund/route.ts) | POST | 管理员退款、失败补偿和幂等性 |
| [`/api/billing`](../../src/app/api/billing/route.ts) | GET | 余额、流水、充值历史与可用渠道 |
| [`/api/billing/topup/coinbase/return`](../../src/app/api/billing/topup/coinbase/return/route.ts) | GET | 保留加密收银台返回路径 |
| [`/api/billing/topup/coinbase/webhook`](../../src/app/api/billing/topup/coinbase/webhook/route.ts) | POST | 核实事件，防止重复入账 |
| [`/api/billing/topup/return`](../../src/app/api/billing/topup/return/route.ts) | GET | 原支付返回参数及最终核验 |
| [`/api/billing/topup`](../../src/app/api/billing/topup/route.ts) | POST | 渠道、金额、余额上限和支付意图 |
| [`/api/billing/topup/webhook`](../../src/app/api/billing/topup/webhook/route.ts) | POST | 保留提供商回调、校验与去重 |
| [`/api/keys/[id]`](../../src/app/api/keys/%5Bid%5D/route.ts) | DELETE | 只能撤销自己的密钥，旧值不得复活 |
| [`/api/keys`](../../src/app/api/keys/route.ts) | GET · POST | 列出有效前缀，明文仅创建时返回 |
| [`/api/usage`](../../src/app/api/usage/route.ts) | GET | 旧汇总和最近调用维持结构，扩展视图独立版本 |
| [`/mcp`](../../src/app/mcp/route.ts) | POST · GET | POST JSON-RPC，保留 GET 405 和 Allow 头 |
| [`/v1/agents/[slug]/message`](../../src/app/v1/agents/%5Bslug%5D/message/route.ts) | POST | A2A 普通响应、免费保护、支付准入和错误 |
| [`/v1/agents/[slug]/stream`](../../src/app/v1/agents/%5Bslug%5D/stream/route.ts) | POST | A2A 事件流、断开、最终状态与结算 |
| [`/v1/chat/completions`](../../src/app/v1/chat/completions/route.ts) | POST | 裸 slug、流式分块和错误信封。模型 ID 另设命名空间 |

## 管理、定时任务与索引（24）

| 路径与源码 | 类型或方法 | 迁移核对项 |
| --- | --- | --- |
| [`/api/admin/agents/[id]`](../../src/app/api/admin/agents/%5Bid%5D/route.ts) | PATCH · DELETE | 审核、更新与移除权限 |
| [`/api/admin/agents`](../../src/app/api/admin/agents/route.ts) | GET | 管理员列表与过滤 |
| [`/api/admin/categories/[id]`](../../src/app/api/admin/categories/%5Bid%5D/route.ts) | PATCH · DELETE | 修改与删除分类时处理被引用关系 |
| [`/api/admin/categories`](../../src/app/api/admin/categories/route.ts) | GET · POST | 分类列表与创建 |
| [`/api/admin/logs`](../../src/app/api/admin/logs/route.ts) | GET | 管理员可见操作记录 |
| [`/api/admin/skills/[id]`](../../src/app/api/admin/skills/%5Bid%5D/route.ts) | PATCH · DELETE | 单条审核、编辑或移除 |
| [`/api/admin/skills/batch`](../../src/app/api/admin/skills/batch/route.ts) | POST | 批量审核和异常反馈 |
| [`/api/admin/skills`](../../src/app/api/admin/skills/route.ts) | GET | 管理员技能列表与过滤 |
| [`/api/admin/stats`](../../src/app/api/admin/stats/route.ts) | GET | 原统计维度和访问权限 |
| [`/api/admin/users/[id]/credit`](../../src/app/api/admin/users/%5Bid%5D/credit/route.ts) | POST | 人工调账必须关联账本及审计 |
| [`/api/admin/users/[id]`](../../src/app/api/admin/users/%5Bid%5D/route.ts) | PATCH | 角色与账号管理边界 |
| [`/api/admin/users`](../../src/app/api/admin/users/route.ts) | GET | 用户检索、分页与访问控制 |
| [`/api/cron/check-github`](../../src/app/api/cron/check-github/route.ts) | GET · POST | 仓库检查与更新 |
| [`/api/cron/health`](../../src/app/api/cron/health/route.ts) | GET · POST | 托管 Agent 探测和历史记录 |
| [`/api/cron/import-hosted`](../../src/app/api/cron/import-hosted/route.ts) | GET · POST | 托管服务导入、去重与审批策略 |
| [`/api/cron/ingestion-health`](../../src/app/api/cron/ingestion-health/route.ts) | GET | 同步状态与异常检查 |
| [`/api/cron/ledger-reconcile`](../../src/app/api/cron/ledger-reconcile/route.ts) | GET | 账本与余额一致性 |
| [`/api/cron/payments`](../../src/app/api/cron/payments/route.ts) | GET · POST | 待处理付款、超时与对账 |
| [`/api/cron/retention`](../../src/app/api/cron/retention/route.ts) | GET · POST | 日志与过期数据清理 |
| [`/api/cron/scrape-agents`](../../src/app/api/cron/scrape-agents/route.ts) | GET · POST | 开源项目采集与更新 |
| [`/api/cron/weekly-digest`](../../src/app/api/cron/weekly-digest/route.ts) | GET · POST | 周期摘要任务与现有触发约束 |
| [`/api/cron/x402-reconcile`](../../src/app/api/cron/x402-reconcile/route.ts) | GET · POST | 单次支付核对和异常处理 |
| [`/sitemap.xml`](../../src/app/sitemap.xml/route.ts) | GET | 站点地图入口与子表地址 |
| [`/sitemap/[id]`](../../src/app/sitemap/%5Bid%5D/route.ts) | GET | 分片、规范链接与公开实体约束 |
