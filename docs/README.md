# TakoAPI Docs

项目工程计划与技术文档索引。

## AI Gateway 设计与实施 · 2026-12-31

**[工程实施与运行手册](ai-gateway/06-implementation.md)** 涵盖文本模型中转、Cuddler 路由与凭据绑定、报价发布、迁移、灰度和验收。模型默认关闭。原 Agent 市集、开源项目、Skills、场景、安装和发布保留独立栏目。

- [设计总览](ai-gateway/README.md) · [产品与导航](ai-gateway/01-product.md) · [界面规格](ai-gateway/02-interface.md) · [现有能力保留矩阵](ai-gateway/03-continuity.md)
- [网关与计费契约](ai-gateway/04-gateway.md) · [分期与验收](ai-gateway/05-delivery.md)
- [18 项实拍对照](ai-gateway/review.html#1-app) · [26 组工程实拍](ai-gateway/06-implementation.md#6-工程实拍) · [BeatAPI 截图与设计对照](ai-gateway/references/README.md) · [本地交互原型](ai-gateway/prototype/index.html) · [真实模型中转](ai-gateway/implementation/1440-inference.webp)

## 既有 Agent 市集与 Skills

[Agent 市集与统一调用方案](agent-marketplace/README.md)记录从 Skills 市场扩展到 Agent 市集的设计过程。[工程交接](agent-marketplace/HANDOFF.md)记录后续实施和部署。下面 00–03 及各期路线图保留当时的记录，当前覆盖范围请对照[路由清单](ai-gateway/03a-routes.md)与代码。

---

## 🔍 全面 Review（2026-09-05）

- **[07-ux-review-2026-09-05.md](07-ux-review-2026-09-05.md)** —— UX 全面审查：信息架构 / 首页 / 发现 / 详情 / 转化漏斗 / 可访问性 / 文案清单，附 U0–U3 分阶段优化计划。
- **[08-tech-review-2026-09-05.md](08-tech-review-2026-09-05.md)** —— 技术全面审查：P0 安全运营（DB 密码泄露、Apple 密钥到期、PR #52）、正确性缺陷、性能、工程化、中期架构，附 T0–T3 分阶段计划与验收标准。

---

## 💳 Web3 / 加密支付（施工中）

- **[09-web3-crypto-payments.md](09-web3-crypto-payments.md)** —— 所有资金环节（充值 / 网关扣费 / MCP / 发布者结算 / 退款 / 上游收费）的加密支付方案：托管收银台 + x402，附选型、流程、数据模型、合规、9A–9F 分阶段计划与 C1–C7 决策清单。**§3 的两个计费缺陷已修复。**

---

## 📋 当前路线图

按顺序执行：

0. **[密钥加固](03-secret-hardening.md)** ✅ 已完成 — 生产密钥已迁入 Secret Manager，CRON_SECRET / NEXTAUTH_SECRET 已轮换
1. **[架构与数据库优化](01-architecture-review.md)** ✅ Phase 1A–1C 已上线 — SkillStatus 枚举 / 事务 / 限流 / 审核流程 / Zod 校验 / Tag + RequestLog 表
2. **[Coding Agent Skills 支持](02-coding-agent-skills.md)** ✅ Phase 2A–2C 已上线 — AgentType + SkillSource schema / GitHub 抓取脚本 / `/agents` 路由

## ✅ 已交付（2026-04-23）

- Prisma 迁移：`001_skill_status_enum`（已应用）、`002_agent_tags_requestlog`（已应用）
- 新 API 库：`src/lib/api.ts` 统一错误、`src/lib/schemas.ts` Zod 校验、`src/lib/ratelimit.ts` 限流、`src/lib/pagination.ts` 分页、`src/lib/requestLog.ts` 请求日志、`src/lib/github.ts` GitHub API 客户端、`src/lib/agents.ts` agent 元数据
- 前端：`/agents`、`/agents/[slug]`、`/profile` 新增 "My Submissions" tab、`/skills` 新增 agent 过滤与 stars 排序、Header 增加 Agents 导航
- 脚本：`scripts/scrape-github-skills.ts`（需 `GITHUB_TOKEN` 运行；见 [02-coding-agent-skills.md](02-coding-agent-skills.md)）

## 🔜 Next up

- 配置 GITHUB_TOKEN secret 并首次运行 scraper 填充各 agent 下的高星技能
- 扩展请求日志覆盖到剩余 admin / search 路由
- 添加 rating / bookmark API（表已存在但未暴露）

## 🏗 基础设施快照

**[00-infrastructure.md](00-infrastructure.md)** —— GCP 项目 / Cloud Run / Cloud SQL / 生产 schema 真实状态（17 models + 行数）。

## 🛠 运维与环境

| 主题 | 所在文档 |
|---|---|
| 密钥 / Secret Manager | [03-secret-hardening.md](03-secret-hardening.md) |
| DB 基础设施（Cloud SQL 连接、代理） | [00-infrastructure.md#cloud-sql](00-infrastructure.md#cloud-sql) |
| DB 迁移策略（已 baseline `0_init`） | [01-architecture-review.md#迁移策略](01-architecture-review.md#迁移策略) |
| GitHub Token 获取与配置 | [02-coding-agent-skills.md#github-token-获取](02-coding-agent-skills.md#github-token-获取) |

## 🔖 约定

- 每个任务分阶段（A/B/C…），每阶段完成后停下来等用户验收，**不一次性交付**。
- 所有 schema 变更通过 `prisma migrate dev --name <desc>` 生成迁移文件并入库。
- 所有破坏性 API 变更在 PR 描述里注明前端影响点。
