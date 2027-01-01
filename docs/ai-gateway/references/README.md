# BeatAPI 截图与设计对照

[回到设计总览](../README.md)　/　[按主题并排看](../review.html)　/　[打开本地图册](index.html)　/　[查看 TakoAPI 原型](../prototype/index.html)

**采集于 2026-12-29 至 30 日 UTC**。从 [BeatAPI 首页](https://beatapi.io/)、[公开站点地图](https://beatapi.io/sitemap.xml)、站内可见导航和用户已登录的 Chrome 工作区获取。另采集 [TakoAPI 中文站](https://takoapi.com/zh) 作为现状基线。下表指向真实截图，目标稿在 [previews](../previews/README.md) 中分开保存。

[![本地图册，按分类、页面、地址和截图编号检索](../previews/1440-refindex.webp)](index.html)

## 查找方法

本地浏览器打开 `index.html`。用 `/` 聚焦搜索，输入 `p002`、`d051`、`/pricing`、`调用日志` 或目标名称。点图放大，方向键切换，Esc 返回。图册可用 `index.html#s039` 直接打开某个画面。长图按宽度显示，可在对话框内滚动。Git 网页如只显示源码，可以直接看下文链接或下载本目录后打开。

**仓库内存储**　重点首屏、交互、控制台、移动和长图都是独立文件。其余路由首屏按 4 × 4 存放到 `sheets/`，单张 864 × 576，图册按编号取对应格。分图只为减少仓库中的文件数量和体积。每张都来自自己的页面。`screens.js` 记录编号、分组、标题、公开 URL、文件及分图位置，`cell` 按从左到右、从上到下由 0 开始。打开图册不请求远程站点，只有主动点击来源链接才会离开本地。

## 覆盖范围

图册共 **1,970 个画面**，其中 BeatAPI 1,941 个，TakoAPI 现状对照 29 个。BeatAPI 公开站点地图四组共 **1,152 个不同的 URL**，均取得 1,440 × 960 的桌面首屏，原始请求均返回 200 且未重定向。数字按 URL 计数，同一套文档或文章模板可能出现多次。

| 编号 / 分组 | 画面数 | 说明 |
| --- | ---: | --- |
| [p001–p095](index.html#pages) | 95 | 首页、目录、定价、生成器、计算器、案例、工具、开源、对比、合作、关于、法律等 |
| [a001–a133](index.html#apis) | 133 | 各类服务详情、API 入口、集成与数据服务 |
| [d001–d657](index.html#docs) | 657 | API 参考、错误、FAQ、接入和指南，含 420 个无语言前缀地址、237 个中文地址 |
| [b001–b267](index.html#blog) | 267 | 博客、分类及文章，含站点地图中的中、英、韩、俄内容 |

以下为**附加画面**，其中有同一页面不同视口、不同状态，以及旧链接的实际跳转或错误结果。不能把画面总数当作独立页面数。

| 分组 | 画面数 | 说明 |
| --- | ---: | --- |
| [登录等](index.html#extras) | 13 | 登录、注册、找回、中文入口与补充工具，含 1 个跳转、2 个旧链接未找到画面 |
| [其他站内链接](index.html#linked) | 154 | 公开导航及内容中链接的其他文档、语言版本和别名。含 47 个跳转和 8 个 404，结果在大图底部标注 |
| [提示词详情](index.html#ideas) | 449 | 本次主站公开集合和补充工具页面中发现的详情链接。仅作模板、元信息和浏览路径研究 |
| [交互状态](index.html#states) | 71 | 导航、语言、筛选、零结果、定价标签、生成器、文档、接入和成本工具。含移动端展开态 |
| [桌面长图](index.html#full) | 26 | 宽 1,440 px。纵向整页，部分站点内部滚动区保持页面自身高度 |
| [移动首屏](index.html#mobile) / [移动长图](index.html#mfull) | 28 / 7 | 390 × 844 视口，目录、价格、接入、文档、登录等代表页面 |
| [登录后控制台](index.html#console) | 39 | Chrome 桌面 28 个画面，1,728 × 823。移动 11 个画面，390 × 844。包括引导、日期筛选和任务查询失败状态，均已脱敏 |
| [加载状态](index.html#loading) | 2 | 工作区连接中的骨架，单独标注，不算作完成加载的页面 |
| [TakoAPI 当前站点](index.html#current) | 29 | 从首页、市集、接入与发布到[场景详情](current/t028.webp)、[博客详情](current/t029.webp)、[注册](current/t021.webp)和[找回密码](current/t022.webp)。未登录的[个人中心](current/t027.webp)和发布页只反映访客可见状态 |

TakoAPI 移动端基线可直接查看[首页](current/t025.webp)、[登录](current/t023.webp)、[注册](current/t024.webp)和[控制台访客状态](current/t026.webp)。在[移动端评审](../review.html#14)中可切换 BeatAPI 和 TakoAPI 现状，右侧保留同一份提案。

范围限于本次公开清单加上可安全访问的交互和账户页面。菜单可组合、持续更新的内容流、所有语言与筛选的排列、用户私有资源详情、开通权益后才有的画面、真实扣款或提交后的结果没有穷举。未创建真实密钥、发起生成、支付、邀请成员、提交工单或修改账户设置。站内两个旧社交数据链接的示例见 [TikTok](desktop/x003.webp) 和 [YouTube](desktop/x004.webp)。

## 从实页到 TakoAPI 的设计决策

| BeatAPI 证据 | 界面中值得采用的行为 | 在 TakoAPI 中的选择 |
| --- | --- | --- |
| [首页](desktop/p001.webp) · [全页](full/p001.webp) · [中文](full/n007.webp) | 单个主标题、可复制接入信息、相邻的行动入口，后续页面按使用过程分段 | [新首页](../previews/1440-home.webp)提供 Base URL、免费试调和 API 目录。密钥与 MCP 单独可达。公告仅在真实更新时出现 |
| [目录菜单](states/s001.webp) · [资源](states/s002.webp) · [支持](states/s003.webp) · [语言](states/s004.webp) | 把常用服务和辅助内容分开，支持从任意页面深链 | 主导航保留目录、调试、价格、文档、工具与社区，原栏目在社区菜单中直接可达 |
| [聚合前](states/s005.webp) · [聚合后](states/s006.webp) · [展示区](states/s007.webp) · [FAQ](states/s010.webp) | 通过接入关系图说明统一入口，问题就地展开 | [过渡版](../previews/1440-transition.webp)只画可用 Agent。目标版再加模型。节点可去详情，图可以切换到对应代码 |
| [模型目录](full/p002.webp) · [文本分类](states/s014.webp) · [系列](states/s017.webp) · [厂商](states/s018.webp) · [空态](states/s019.webp) | 侧栏筛选、卡片分组、局部搜索、零结果保留上下文 | [API 目录](../previews/1440-catalog.webp)以可执行性作为第一层条件。保留原混合市集和自托管项目入口 |
| [数据目录](full/p003.webp) · [广告](states/s020.webp) · [SEO](states/s069.webp) · [搜索](states/s070.webp) | 相邻目录使用同一框架，按对象类型更换字段 | 真实数据产品接入后再开放，避免用项目、Skills 或抓取数量冒充 API 供给 |
| [文本](full/a025.webp) · [图片](full/a017.webp) · [视频](full/a049.webp) · [工作流](full/a004.webp) · [搜索](full/a123.webp) · [社交](full/a129.webp) | 同一详情骨架按输入类型提供参数、示例、试用和价格 | [目标详情](../previews/1440-detail.webp)先讲 API ID、协议、限制与付费方。Agent 另保留 A2A 能力与发布者信息 |
| [参数选择](states/s048.webp) · [调用步骤](states/s049.webp) · [工作流 JSON](states/s062.webp) · [图片版本](states/s065.webp) · [搜索 MCP](states/s067.webp) | 表单、代码、版本与接入方式按上下文切换 | 同一元数据生成详情、代码和调试参数。未支持的协议不生成示例 |
| [价格页](full/p005.webp) · [文本](states/s021.webp) · [实时](states/s027.webp) · [免费](states/s028.webp) · [数据](states/s029.webp) | 同级划分可比较的计量类型，单位和名称贴近报价 | [价格表](../previews/1440-pricing.webp)区分每百万输入、输出、按次、免费和上游支付。不复制折扣率 |
| [费用计算器](full/p009.webp) · [图片](states/s057.webp) · [视频](states/s058.webp) · [音频](states/s059.webp) · [预算](states/s061.webp) | 工作量改变时联动参数和合计 | 用样例算清单次及月度成本。计量与账本采用同一修订和精度 |
| [生成器](desktop/p008.webp) · [模型选择](states/s033.webp) · [规格](states/s034.webp) · [灵感](states/s035.webp) · [历史](states/s036.webp) | 目标选择和参数围绕输入区，历史与当前输入分离 | [调试台](../previews/1440-play200.webp)采用请求与响应并排，保留上次明确选择。历史默认只存元数据 |
| [文档](desktop/d001.webp) · [快速开始](full/d407.jpg) · [搜索](states/s037.webp) · [Python](states/s039.webp) · [429](states/s040.webp) · [试用](states/s041.webp) | 目录、端点说明、代码、错误和调试靠近 | [文档提案](../previews/1440-docs.webp)保留原页锚点、错误语义和代码语言。示例可带目标进入调试 |
| [接入](full/a125.webp) · [Codex](states/s053.webp) · [MCP](states/s054.webp) · [CLI](states/s055.webp) · [401](states/s056.webp) · [OpenClaw](full/d394.webp) | 先选工具，再选接入方式和验证方法 | [工具提案](../previews/1440-install.webp)保留原有脚本、插件、npx 和卸载。区分发现与实际调用的权限 |
| [工具](full/p015.webp) · [案例](full/p010.webp) · [提示词](full/p014.webp) · [开源](full/p039.webp) · [对比](desktop/p013.webp) | 辅助内容有独立索引，用工作任务串回服务 | [社区资源](../previews/1440-market.webp)容纳现有项目、Skills、榜单、场景和发布。新内容站点按维护能力逐项评估 |
| [企业](full/p006.webp) · [费用归属](states/s074.webp) · [创作者](desktop/p007.webp) · [推荐](desktop/p069.webp) · [合作](desktop/p070.webp) | 团队、商业与创作者内容从开发者主路径分离 | 首版以个人账户为主，团队角色、预算、邀请和分成只在真实支持后开放 |
| [登录](full/n001.webp) · [注册](desktop/n013.webp) · [找回](desktop/n014.webp) | 登录表单和权益说明分开，找回入口可见 | 复用 TakoAPI 的身份提供方和受控回跳，不能因为参考站存在某渠道就新增承诺 |
| [博客](full/n006.webp) · [更新](desktop/p072.webp) · [隐私](desktop/p073.webp) · [条款](desktop/p074.webp) | 页脚保留公开记录与政策出口 | 保留当前博客、隐私、条款和退款路径，按实际功能更新披露 |
| [移动首页](mfull/p001.jpg) · [菜单](states/s042.webp) · [目录](states/s043.webp) · [资源](states/s044.webp) · [筛选](states/s045.webp) · [文档](states/s047.webp) | 移动端采用层级菜单与抽屉，控制工具行长度 | [移动方案](../previews/390-home.webp)保留地址和首调按钮。价格、日志按记录转为有标签的卡片 |

## 登录后控制台

| 参考截图 | 对应的 TakoAPI 设计 |
| --- | --- |
| [c01 概览](console/c01.webp) · [c10 开始使用](console/c10.webp) | 将密钥、首调和最近记录放在同一工作区。无真实数据时给可操作空态 |
| [c02 API 密钥](console/c02.webp) · [c16 个人令牌](console/c16.webp) | 网关密钥单独管理。不要把个人管理权限和付费调用权限混成同一种凭证 |
| [c03 用量分析](console/c03.webp) · [c04 调用日志](console/c04.webp) · [c05 任务日志](console/c05.webp) | 汇总可进入请求明细，异步受理与已完成分开。任务类指标随实际能力开放 |
| [c06 充值](console/c06.webp) · [c07 订单与兑换](console/c07.webp) | 把余额、充值、实入与订单状态分开。实际支付渠道仍由 TakoAPI 服务端返回 |
| [c08 提交工单](console/c08.webp) · [c09 我的工单](console/c09.webp) | 首期用错误分类和脱敏的请求 ID 辅助排查，正式工单需先具备处理队列 |
| [c11 团队](console/c11.webp) · [c12 资料](console/c12.webp) · [c13 成员](console/c13.webp) · [c14 审计](console/c14.webp) | 账户资料保留。团队所有权、成员与审计完整后再引入工作区切换 |
| [c15 登录安全](console/c15.webp) · [c17 限制与访问](console/c17.webp) | 只展示确实能由后端强制执行的限制。敏感改动需要确认与审计 |
| [c18 连接](console/c18.webp) · [c19 偏好](console/c19.webp) · [c20 Webhooks](console/c20.webp) | MCP 连接、语言偏好与事件回调按权限分开。回调只有在签名验证、密钥轮换、投递与重试记录齐备后开放 |
| [c21 邀请好友](console/c21.webp) · [c22 实时会话](console/c22.webp) | 邀请与付费试调分开。实时服务需要独立会话状态、起止时间和计量契约，不能复用任务数代替会话数 |
| 新手引导 · [c23 工作区](console/c23.webp) → [c27 密钥](console/c27.webp) → [c28 账单](console/c28.webp) → [c29 分析](console/c29.webp) → [c30 成员](console/c30.webp) | [首次试调](../review.html#15)优先解释直接相关的服务、密钥和费用。非必需介绍可跳过，用户可从接入页再次查看 |
| [c24 时间范围](console/c24.webp) | 先展示服务端已有的 14 个 UTC 日桶，支持区间查询后再增加快捷日期和自定义范围 |
| [c25 设置加载中](console/c25.webp) · [c26 邀请加载中](console/c26.webp) | 工作区连接时间过长时提供重试与帮助入口。两张图只作为等待状态参考 |
| [c31 移动概览](console/c31.webp) · [c32 导航](console/c32.webp) · [c33 密钥](console/c33.webp) · [c34 分析](console/c34.webp) | [概览](../review.html#16)的余额与用量逐行可读。[密钥卡片](../review.html#17)将状态和操作放在可见范围，长标识按需查看 |
| [c35 调用日志](console/c35.webp) · [c36 任务查询失败](console/c36.webp) · [c41 正常任务列表](console/c41.webp) | [日志卡片](../review.html#18)保持字段名。区分记录获取失败与原调用失败。重试仅刷新查询，不能再次发送任务 |
| [c37 移动充值](console/c37.webp) · [c38 工单](console/c38.webp) · [c39 接入](console/c39.webp) · [c40 设置](console/c40.webp) | 金额、渠道、实入和确认放在同一操作区。长表单按主题分组。窄屏设置先选分区再展示其内容 |

工作区连接恢复后，已补采连接、偏好、Webhooks、邀请好友和实时会话。保留恢复前的等待态与移动端任务查询失败画面，便于评审异常处理。控制台截图不保留私人工作区 URL。灰色实心遮挡用于保护身份、工作区、API Key、邀请链接、用量与交易等信息。

## 如何维护

- 以 [界面规格](../02-interface.md) 与 [能力矩阵](../03-continuity.md) 为实施依据。截图保留第三方页面采集时的界面，不构成对其可用性、性能、定价或支持范围的验证。
- 新截图沿用分组与稳定编号，避免覆写旧决策依赖的图。更新 `screens.js` 后检查来源、状态、图片尺寸和图册直达链接。控制台只收录脱敏副本，不加入账号数据和会话信息。
- 第三方商标、图片、文案、客户案例和统计仅作设计研究参考，不作为 TakoAPI 上线素材或营销依据。部署忽略规则已排除仓库 `docs` 目录。
