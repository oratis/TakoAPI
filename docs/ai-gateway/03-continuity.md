# 03 · 能力保留与迁移矩阵

[总览](README.md)　/　[逐条路由与源码](03a-routes.md)　/　[网关契约](04-gateway.md)　/　[上线验收](05-delivery.md)

基线为 `33e45bf4f`。**保留意味着原链接、数据、权限、可操作性和结果语义继续成立。** 导航位置可以改变。原来的列表不能强制跳到只显示模型的目录，不能把自托管项目计入 API 库存，也不能为了接入网关而要求阅读、安装或发布用户预充值。

[基线清单](03a-routes.md)覆盖原有 32 个页面与 64 个路由处理器。[工程增量](06-implementation.md)列出新增的 7 个页面和 10 个处理器。以下列出界面分区、非页面能力和兼容要求。所有地址省略语言前缀。

## A. 首页与发现

| 当前能力与证据 | 在新站的位置 | 必须延续的行为 |
| --- | --- | --- |
| [首页](references/current/t001.webp)与 [getHomeData](../../src/lib/catalog.ts) | 网关首屏下方六个分区，**新增** `/community` 展开原有内容 | [现有首页](../../src/app/%5Blocale%5D/page.tsx)最多展示 12 个分类、精选和最新技能各 4 项、托管服务与开源项目各 8 项。场景须至少包含 20 条已批准资源，按数量取前 10 个。保留总数和安装捷径，托管推荐排除明确宕机项。聚合页复用同一份缓存数据 |
| [混合市集](references/current/t002.webp) | `/agents`，社区资源 → Agent 市集 | 默认继续混合展示经批准资源，每页 24，保留 `q`、`category`、`scenario`、`kind`、`protocol`、`pricing`、`sort`、`page`。现有排序含最新、星标、调用量和评分，按 kind 限定 |
| [托管服务](references/current/t019.webp)与[详情](references/current/t020.webp) | `/agents?kind=HOSTED`、`/agents/[slug]`。可调用的子集同时进入 **新增** `/catalog` | 显示协议、A2A 版本、端点、AgentCard、流式、计费、探测时间、场景、标签、技能声明、评分、收藏、调用示例。探测通过只代表探测项可达，不能替代业务成功率 |
| [开源项目](references/current/t003.webp)与[项目详情](references/current/t016.webp) | `/agents?kind=PROJECT` 独立入口，详情仍用原 slug | 保留星标、仓库、README、许可证与自托管说明。隐藏不适用的托管价格和协议过滤，保留最新 / 星标排序及缺失资料回退。不可通过调试台直接执行 |
| [场景](references/current/t005.webp) | `/scenarios`、`/scenarios/[slug]`、`/agents?scenario=…` | 继续有场景索引、详情、内链和筛选。现有计数包含获批的不同 kind，显示为资源数。新增可调用数单独计算 |
| [Skills](references/current/t004.webp) | `/skills` 和社区技能专区 | 每页 24。名称、描述与作者搜索，分类、`agent`、`source`（`github`、`user`、`curated`）、页码及 `relevance/latest/popular/views/stars` 排序，相关度只在有查询时启用。保留九种 AgentType 的现有别名与规范化 |
| [Skill 详情](references/current/t018.webp) | `/skills/[slug]`，继续兼容原有 ID 查询语义 | 作者、摘要、使用流程、依赖、README、浏览计数、点赞、评分及评论、收藏。存在 `installCmd` 才展示对应 CLI，其他来源保留提示和 GitHub / ClawHub / ClawSkills 链接。未批准内容只允许提交者或管理员查看 |
| [榜单](references/current/t011.webp) | `/trending`，Skills 内及资源菜单保留直达 | 每页 50，保留搜索、分类、下载量、星标、点赞、浏览量及 `popular` 到 `likes` 的别名。分开标注第三方下载 / 星标和站内互动，不能当作网关用量 |
| [站内搜索](../../src/components/ui/SiteSearch.tsx) | 页头、社区与各目录 | 继续按目标类型提交表单。**新增**模糊匹配分组和快捷键，不剥夺原生链接、键盘、读屏和无脚本访问能力 |

上线条件是让原有市集用户从任意一级页面打开资源菜单后一次选择就能到原栏目。手机菜单始终保留「社区资源」。运营可调整推荐次序，不能隐藏可用栏目。

## B. 发布、账号与社区内容

| 原入口 | 保留及新增 |
| --- | --- |
| [发布 Agent](references/current/t009.webp) · `/submit-agent` | 保留登录回跳、AgentCard URL 验证与预览、手动填写、协议、能力、价格、提交及审核反馈。保留服务端 URL 加载限制。模型供应商准入另行管理 |
| [提交 Skill](references/current/t010.webp) · `/submit` | 保留 GitHub / ClawSkills 来源选择、手动修正、分类、简介、高级说明和依赖、校验与审核。[现有自动填充处理器](../../src/app/api/skills/auto-fill/route.ts)仅解析 GitHub。其他来源允许手填，抓取失败不能清掉用户已填内容 |
| [本地投稿草稿](../../src/lib/skill-draft.ts) | 旧原型仅在内存中保存内容。用户有 JSON 副本时，可导入空白表单并按分类名或 slug 匹配。保留当前来源、简介、依赖和用法，忽略身份、审核结果及计数。可以重新导出，提交仍需明确确认 |
| 个人资料与提交记录 · `/profile` | 头像菜单直达。保留 `tab=agents` 或 `tab=skills`、`status`、计数、状态和审核意见。两类均有待审、已批准、已驳回，Agent 另有停用。继续使用原用户身份 |
| [收藏](references/current/t015.webp) · `/bookmarks` | 已有页面加载获批 Agent 收藏。技能已有收藏接口，**新增**技能标签页读取原数据。取消收藏仍可从详情完成，旧数据无需转换为新的网关目标 |
| [登录](references/current/t012.webp) · [注册](references/current/t021.webp) · [找回](references/current/t022.webp) | 保留 `/auth/signin`、`/auth/signup`、`/auth/forgot`、`/auth/reset`。凭证登录、Google、按配置显示 Apple、邮箱验证、登出与会话继续可用。延续已有老账号验证策略。回跳不携带密钥或待发送正文 |
| [徽章](references/current/t014.webp)、[博客](references/current/t013.webp)、法律页面 | `/badge` 和 `/api/badge/[slug]` 继续给仓库嵌入。`/blog`、`/blog/[slug]` 保留文章和 SEO。页脚保留 `/terms`、`/privacy`、`/refunds`。对外付费与数据处理范围调整时同步复核 |

[注册与回跳](../../src/lib/callback-url.ts)默认把新用户送到控制台，显式的安全站内地址仍优先。保留[移动登录](references/current/t023.webp)与[移动注册](references/current/t024.webp)在短屏中的操作可达性。[PublisherTrial](../../src/components/dashboard/activation-link.tsx) 继续从自托管项目、个人中心、Agent 或 Skill 提交成功页推荐另一个免费托管服务，不改变原作品的部署方式、审核结果或可调用性。

旧的程序化注册仍可能签发 `User.apiKey`。通用提交端点的身份解析见 [api-user.ts](../../src/lib/api-user.ts)，独立网关密钥见 [apikey.ts](../../src/lib/apikey.ts)。两者不要在 UI 中都称为同一把可用于计费的密钥。兼容期保留已有调用方式，迁移、轮换、废弃须有独立通知和测试。

## C. 开发者与已有调用者

| 入口与事实来源 | 保留范围 | 网关版增量 |
| --- | --- | --- |
| [API 文档](references/current/t006.webp) · [内容定义](../../src/lib/docs-content.ts) | `/docs` 中 `#quickstart`、`#authentication`、`#discovery`、`#gateway`、`#mcp`、`#errors`、`#limits` 和逐端点锚点。现有示例语言、错误和限制说明继续可复制 | 模型目录和 ID 解释、协议支持表、估价、错误与请求日志交叉链接 |
| [安装页](references/current/t007.webp) · [安装包](../../packages/takoapi-install/README.md) | `/install`、[安装脚本](../../public/install.sh)、`npx takoapi-install`、Claude Code、Codex、OpenCode、插件、MCP 配置、排错与卸载 | 增加 API、助手接入及仅安装技能三个入口，分别验证。继续保持技能源、分发包和插件的内容一致 |
| [机器可读 Skills](../../src/app/api/agent/route.ts) | `/api/agent` 默认 Markdown，`?format=json`、搜索、分类和分页继续可读。这里返回技能 | 与模型发现拆开。旧 Agent 客户端不会突然收到不同 JSON |
| [Agent 注册表](../../src/app/api/registry/route.ts) | `/api/registry` 默认 Markdown，可选 JSON。保留总数、kind、协议、分类、搜索、排序与价格字段，默认 200、最多 1,000，先托管后项目。保留可调用标记和按条件出现的支付信息 | **新增** `/v1/models` 提供模型发现。不要把模型伪装成有 A2A 端点的 Agent |
| [MCP](../../src/app/mcp/route.ts) | `/mcp` 继续支持匿名 `search_agents`、`get_agent`、`search_skills` 和受授权约束的 `invoke_agent`。保留按条件可用的支付路径与 JSON-RPC 语义 | 有需求时另建模型工具，独立声明权限和计费，原工具名与输入不变 |
| [普通调用](../../src/app/v1/agents/%5Bslug%5D/message/route.ts)、[流式](../../src/app/v1/agents/%5Bslug%5D/stream/route.ts)、[聊天兼容](../../src/app/v1/chat/completions/route.ts) | 两个 `/v1/agents/[slug]/*` 路径，A2A 0.3 / 1.0、普通与 SSE、OpenAI 聊天兼容的历史裸 slug、鉴权、限流、失败语义与账本 | 模型使用独立前缀，旧 slug 不迁移。详见[路由和结算](04-gateway.md) |
| [个人控制台](references/current/t008.webp) · [首调组件](../../src/components/dashboard/first-agent-call.tsx) | `/dashboard` 继续能创建及撤销密钥、免费首调、看用量与近期调用、余额、充值、手续费、历史与支付状态 | 原单页按标签拆开，根地址保留概览。支持按请求查详情与核价。未选标签时仍处理旧支付回跳参数 |

## D. 后台、运维、数据与多语言

| 范围 | 保留契约与检查 |
| --- | --- |
| 管理后台 | `/admin`、`/admin/agents`、`/admin/skills`、`/admin/categories`、`/admin/users`、`/admin/logs` 全部保留。统计、单条或批量审核、分类关系、用户角色、人工调账和日志沿用服务端授权。新增模型上架、停用、价格变更和线路操作需要独立授权、留痕和回滚 |
| 付款与对账 | 保留所有充值、返回、回调、管理员退款、账本和 x402 处理器。旧支付意图无论使用哪版 UI 创建，都能在新版或回滚后完成。账本调整追加凭证，不能重写旧记录 |
| 后台任务 | GitHub 检查、项目采集、托管导入、Agent 健康、采集健康、支付、账本与 x402 对账、数据保留和周报的 10 条 cron 路由保留原授权与触发条件。代码中存在路由不等于生产已启用调度 |
| 发布与分发 | 保留 `scripts/` 的抓取、同步、回填、检查和分发流程，[技能源](../../takoapi_skill/)、[插件](../../plugins/takoapi/)、CLI 包、原部署及同步构建入口。新增模型同步使用独立数据源和开关 |
| 共享数据 | 用户、提交者、审核记录、书签、评分、计数、别名、类别、健康历史、API Key、调用、支付与账本 ID 继续可追溯。新目录是筛选后的投影。无需复制一份 Agent 或把 Skill 写成模型 |
| 语言与索引 | 遵循 [routing.ts](../../src/i18n/routing.ts) 的 15 种语言，英文无前缀，其他语言保留前缀。沿用 [proxy.ts](../../src/proxy.ts) 对接口和元数据的排除、非英语 Agent / Skill 详情的 `noindex, follow`、原 canonical 与 hreflang。保留站点地图分片、robots、manifest、OG 和 Twitter 图片。个人页不入索引 |
| 异常与隐私 | 保留 `error`、`not-found`、未知路由、权限不足和服务不可用等独立处理。沿用 [Analytics](../../src/components/Analytics.tsx) 同意后再加载的逻辑。拒绝分析不影响核心操作。埋点、错误报告、截图及缓存不包含密钥、请求内容和个人支付资料 |

## E. 旧版 OpenClaw 原型的额外兼容项

拉取上游时还存在一套较早的本地市场原型。以下路径未包含在 `33e45bf4f` 的 96 个入口中。为避免遗漏，把其独有交互也列入设计范围，不将这些路径当作已上线契约。

| 旧版行为 | 迁移建议与验收 |
| --- | --- |
| `/login`、`/register`、`/account` | 为旧链接设置站内别名，分别进入登录、注册、个人中心。保留来源页面及语言。用户本地试填的账号不能直接转成已验证线上用户 |
| 技能种子、精选、类别、检索、喜欢、提交、个人列表 | 映射至对应 Skills 分区和真实登录后的提交记录。保留本地稿件的导出或显式导入机会。演示点赞和种子统计不计入线上热度 |
| `/openclaw` 与首页可读摘要 | 在接入工具保留 OpenClaw 阅读与复制入口。首页预览 12 项、完整阅读 28 项的展示方式可复用获批记录生成 |
| `/api/openclaw-feed` | 旧原型返回 24 项 Markdown。若保留这个地址，用兼容适配器按原格式生成。`/api/agent` 的默认条数、字段和标题不同，不能直接重定向后声称完全兼容 |

**上线检查**　每个分区都要在游客、登录用户、提交者和管理员四类身份中按权限走查。旧地址直接访问、站内菜单访问、登录后回跳、刷新和回退均保持上下文。任何旧 API 指向新对象、权限放宽、数据丢失或原有付费客户端被改价都应阻断切换。
