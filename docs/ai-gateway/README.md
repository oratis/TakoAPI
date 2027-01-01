# TakoAPI · AI Gateway 重构方案

**2026-12-31 · 设计与开发**　[工程实施](06-implementation.md)　/　[回到工程文档](../README.md)　/　[18 项实拍对照](review.html#1-app)　/　[交互原型](prototype/index.html)　/　[截图图册](references/index.html)　/　[按界面查看参考](references/README.md)

> **把首次成功调用放到首页的中心。** 让开发者先看见可调用的目标、协议和费用，用一个入口接入模型与托管 Agent，再从同一条请求记录确认结果与扣费。原有市场、开源项目、Skills、场景、安装和发布保留独立入口。

[![BeatAPI 参考和 TakoAPI 目标版首页并排评审](previews/compare.jpg)](review.html)

## 先看哪一版

- **工程版**　入口、目录、价格、调试、五个控制台分区和模型管理已接入应用。文本模型中转复用 Cuddler 的路由约定和服务端凭据。查看[26 组工程实拍](06-implementation.md#6-工程实拍)、[本机真实推理](implementation/1440-inference.webp)、[用量](implementation/1440-usage.webp)和[单笔结算](implementation/1440-request.webp)。配置、实测范围及未上线项见[实施记录](06-implementation.md)。
- **改造前**　以 [`33e45bf4f`](https://github.com/oratis/TakoAPI/commit/33e45bf4ff981350b80d9cffcb8688f344fcd498) 和 [TakoAPI 中文站](https://takoapi.com/zh) 为基线。已有 Agent 网关、MCP、密钥、计量和预付账本。原有聊天接口将 `model` 解释为 Agent slug。
- **过渡版**　先让现有托管 Agent 走通「挑选 → 查价 → 首调 → 看记录」。首页用「一个 API，调用托管智能体」，模型开关关闭时不展示模型库存、计价、测速或供应商承诺。
- **目标版**　接入通过验收的文本模型后，主标题切换为「一个 API，接入模型与智能体」。API 目录、调试与价格使用同一套目标 ID。图片、音频、视频、数据和工作流按能力逐项开放。**原型默认展示目标版，顶条可切换到过渡版。所有服务名、价格、时延和记录均为演示数据。**

## 评审路线

| 想确认的事 | 去哪里看 |
| --- | --- |
| 为什么调整首页、导航和商业路径 | [01 · 定位、入口与用户路径](01-product.md) |
| 从参考界面取什么、舍弃什么 | [BeatAPI 逐页对照与图册说明](references/README.md) |
| 每个页面如何布局、交互、降级 | [02 · 界面设计与组件规范](02-interface.md) |
| 老用户、旧链接和现有后台如何保留 | [03 · 能力保留与迁移矩阵](03-continuity.md) · [96 个路由逐项核对](03a-routes.md) |
| 怎么从 Agent 网关扩展到模型，计量如何核验 | [04 · 接口、路由与账本](04-gateway.md) |
| 分几步上线、如何验收和撤回 | [05 · 分期与验收](05-delivery.md) |
| 如何配置模型、运行代码和检查计费 | [06 · 工程实施与运行手册](06-implementation.md) |

本地直接打开 [对照评审](review.html)、[目标版原型](prototype/index.html) 或 [过渡版原型](prototype/index.html#transition)，不依赖服务、登录或真实密钥。Git 网页仅显示源码时，可查看 [过渡版首屏](previews/1440-transition.webp)、[目标版首屏](previews/1440-home.webp)、[整页](previews/1440-long.webp)、[移动首页](previews/390-home.webp)、[目录](previews/1440-catalog.webp)、[详情](previews/1440-detail.webp)、[价格](previews/1440-pricing.webp)、[调试台](previews/1440-play.webp)、[控制台](previews/1440-console.webp) 和 [社区](previews/1440-market.webp)。

1. 在 API 目录搜索 `Swift`，打开详情，切换 Python，再打开费用估算。默认 1,200 个输入、300 个输出、每月 10,000 次，示例月费为 **$12**。
2. 从「免费试调 API」[确认并发送](prototype/index.html#trial)，或从「获取 API Key」只创建演示密钥。再切到模型，分别模拟成功和 429。点日志的请求 ID，查看扣费和余额变化。
3. 打开「社区资源」，比较托管、自托管和本地安装的操作。用 `⌘/Ctrl K` 一次搜索三种入口。刷新或点击页脚「重置演示」恢复初态。

原型覆盖核心流程，另有[桌面和移动端的 33 组画面](previews/README.md)。账号、团队、运营、支付、提交审核等由规格及矩阵定义，演示不会接入真实服务。此目录是仓库设计资料，用户访问的站点 `/docs` 仍是 [API 参考页](../../src/app/%5Blocale%5D/docs/page.tsx)。

参考图册包含 [BeatAPI 1,941 个画面](references/README.md)和 [TakoAPI 现状 29 个画面](references/index.html#current)。建议重点对比[免费试调](review.html#15)、[移动概览](review.html#16)、[移动密钥](review.html#17)与[移动日志](review.html#18)。登录后的桌面与移动画面均已遮挡账户信息。站点地图、交互状态、重定向、错误和加载画面分开计数。

维护时可在仓库根目录运行 `npm run check:gateway`。这个[离线检查](verify.mjs)核对清单中的图片与分图位置、原型和实拍的两种视口、文档内的相对链接以及当前页面和处理器与迁移清单的差异。安装依赖和 Chrome 后运行 `npm run check:gateway-ui` 复查 180 个评审组合。另见[本地浏览器验证](06-implementation.md#在隔离环境复查)和[验收流程](05-delivery.md)。

## 采用的三项默认决策

| 问题 | 建议默认值 | 改变建议的条件 |
| --- | --- | --- |
| 第一批供给 | 先接入可返回可信用量的文本服务，至少两条独立供应路径完成一致性验证后才宣传多供应商 | 有明确多模态需求且任务、存储、回调、费用及删除策略齐备 |
| 自动切换 | 固定用户选择的目标，首版关闭跨模型替换 | 同一逻辑模型已有多条等价线路、用户同意且可验证成本边界 |
| 团队与付费 | 沿用个人账户、现有网关密钥与预付账本，保留按条件开放的支付路径 | 工作区所有权、权限、预算强制执行和审计完成后再开放团队入口 |

历史背景见 [Agent 市集方案](../agent-marketplace/README.md)、[UX 复盘](../07-ux-review-2026-09-05.md)、[MCP 与安装](../04-mcp-and-npx-distribution.md) 和 [支付方案](../09-web3-crypto-payments.md)。早期路线图中的进度标记保留作历史记录，本次能力核对以代码为准。
