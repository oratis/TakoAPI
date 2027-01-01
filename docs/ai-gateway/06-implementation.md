# 06 · AI Gateway 工程实施与运行手册

[工程索引](../README.md)　/　[设计总览](README.md)　/　[接口与计费设计](04-gateway.md)　/　[原有 96 条路由](03a-routes.md)　/　[阶段与验收](05-delivery.md)

**2026-12-31 · 本地实现**　A–D 的应用改造已进入仓库工作区。默认展示已有托管 Agent，真实文本模型需在部署环境逐条授权、定价、发布。没有内置演示模型、上游密钥或自动扣费的种子数据。未迁移生产数据库，未修改线上流量或 Cuddler 的配置。

## 1. 从界面走一遍

1. 进入首页。匿名用户可查看网关路径、代码、目录、价格、社区和文档。`⌘/Ctrl K` 按关键词分组检索 API、项目、Skills、场景和文档。用上下键选中、回车进入、Esc 返回。禁用脚本时从社区的原生搜索表单选择范围。菜单按访问者权限显示模型入口。
2. 从目录打开一个目标。详情、价格、示例和调试台通过 `target` 保持同一个 API ID。模型价格按每百万输入和输出 tokens 分列。按次 Agent 和上游收款分别显示。可切换 cURL、Python、TypeScript，Agent 另有 A2A 示例。
3. 在 `/dashboard?tab=keys` 创建密钥。完整密钥只返回一次。调试台使用已登录会话和本人的有效密钥 ID，浏览器无需再提交密钥正文。登录或返回页面不会自动发送消息。免费首调保留原推荐逻辑及免费保护头。
4. 在调试台明确确认后发送，查看响应、请求 ID、用量或拒绝原因。通过 `/dashboard?tab=logs&request=…` 打开详情，再从账本回查同一笔请求。密钥撤销后仍可查本人的历史记录。
5. 原 Agent 详情、市集、开源项目、Skills、场景、榜单、发布审核、安装、MCP、个人中心、支付及管理入口保留。旧的 `/login`、`/register`、`/account` 由 [proxy](../../src/proxy.ts) 跳转到现有账号页面。旧首页仍可用开关单独恢复。
6. 从场景进入 `/catalog?type=agent&scenario=frontend`，核对可调用的托管 Agent 数。项目留在社区。登录后打开 `/bookmarks?tab=skills` 查看收藏，`/profile?tab=skills&status=PENDING` 查看自己的待审作品。登录回跳保留有效的标签与审核筛选。
7. 在 `/submit` 的空白表单中[导入一份 JSON 草稿](../../src/lib/skill-draft.ts)或导出当前内容，单份限 4 MiB。旧原型的投稿只保存在页面内存中。已有本地副本可按名称、摘要、来源、分类和高级说明恢复。导入会忽略旧身份、审核结果及计数，不会自动抓取内容、发布或写入数据库。

### 新增路由

以下为相对 `33e45bf4f` 新增的 7 个页面和 10 个处理器。表中省略界面的语言前缀。英语无前缀，简体中文使用 `/zh`。机器接口不带语言前缀。

| 入口与实现 | 访问和行为 |
| --- | --- |
| [`/catalog`](../../src/app/%5Blocale%5D/catalog/page.tsx) | 按类型、提供方、协议、价格、流式能力筛选，支持 URL 恢复 |
| [`/models/[slug]`](../../src/app/%5Blocale%5D/models/%5Bslug%5D/page.tsx) | 模型价格版本、有效期、能力、接入代码和错误说明。未获试点权限的访问者看不到私有详情 |
| [`/pricing`](../../src/app/%5Blocale%5D/pricing/page.tsx) | 同源价目表和单次、月度估价，拦截不合法的上下文和输出上限 |
| [`/playground`](../../src/app/%5Blocale%5D/playground/page.tsx) | 匿名预览。登录后可选择密钥，单次确认，普通或流式调用，停止和检查结果 |
| [`/community`](../../src/app/%5Blocale%5D/community/page.tsx) | 六组社区入口，保留原发现、安装与提交功能 |
| [`/openclaw`](../../src/app/%5Blocale%5D/openclaw/page.tsx) | 从已审核技能生成可复制的 Markdown |
| [`/admin/gateway`](../../src/app/%5Blocale%5D/admin/gateway/page.tsx) | 管理员查看开关和有效价目、导入候选、发布新版本、暂停 |
| [`GET /api/catalog`](../../src/app/api/catalog/route.ts) | 统一可调用目录，支持 `q/type/provider/protocol/scenario/price/stream/sort/page/limit`。有关键词且传 `include=community` 时附加已审核的 `projects` 与 `skills`，各最多三项，仅含名称和 slug，不进入 `items` 或分页统计。试点及社区结果禁止共享缓存 |
| [`GET /v1/models`](../../src/app/v1/models/route.ts) | 网关密钥鉴权，返回该持有者可调用的模型。Agent 继续走原注册表 |
| [`POST /api/playground/run`](../../src/app/api/playground/run/route.ts) | 同源 JSON、会话、有效密钥所有权和价格复核，复用真实网关限流和计费 |
| [`GET /api/usage/v2`](../../src/app/api/usage/v2/route.ts) | 本人用量，合计、逐日补零、按目标分组。旧 `/api/usage` 保留 Agent 口径 |
| [`GET /api/invocations`](../../src/app/api/invocations/route.ts) | 本人请求，时间和 ID 联合游标，默认 20 条，最多 100 条 |
| [`GET /api/invocations/[id]`](../../src/app/api/invocations/%5Bid%5D/route.ts) | 本人详情，含价格快照、已核实用量、结算和本人账本。无权限与不存在均返回 404 |
| [`GET /api/openclaw-feed`](../../src/app/api/openclaw-feed/route.ts) | 已审核技能的 Markdown 摘要，保留已有 `/api/agent` |
| [`GET /api/admin/gateway/upstreams`](../../src/app/api/admin/gateway/upstreams/route.ts) | 管理员手动读取上游候选与已绑定线路，过滤无文本计量条件的条目 |
| [`GET / POST /api/admin/gateway/models`](../../src/app/api/admin/gateway/models/route.ts) | 读写时复核数据库管理员角色。发布与暂停检查同源、版本号并写审计记录 |
| [`POST /api/cron/gateway`](../../src/app/api/cron/gateway/route.ts) | 仅接受 `Authorization: Bearer $CRON_SECRET`，清理到期冻结和短期运营字段 |

`GET /api/usage/v2` 与请求列表共用 `from` 和 `until`，均为 UTC 日期，左闭右开，默认含今天的 14 天，最长 92 天。可叠加 `key`（密钥记录 ID）、`target`（完整 API ID）、`type=agent|model`、`id`、`outcome=completed|pending|failed`。列表传回的 `next` 原样作为 `cursor`，翻页保持其他条件不变。请求数含已入库的拒绝，执行数排除未发往上游的拒绝。用量报表的支出只计平台预付。

## 2. 本地启动与数据库升级

使用仓库 [.nvmrc](../../.nvmrc) 版本，准备隔离的 PostgreSQL 及本地 `DATABASE_URL`、`NEXTAUTH_URL`、`NEXTAUTH_SECRET`。不要将开发命令指向线上数据库。

```sh
npm ci
npx prisma generate
```

**全新空库** 可用下列命令建立当前表，并补齐 Prisma 模型无法表达的目标互斥约束。第二条仅在未安装该约束的全新空库执行一次。

```sh
npx prisma db push --skip-generate
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/021_gateway_targets/migration.sql
npm run dev
```

**从旧版本升级** 先备份，在副本上核对迁移历史与基线。已有库按仓库的变更流程分批执行 SQL，避免用 `db push` 覆盖既有约束。数据库和应用需分步放行。

1. 执行 [020_gateway_catalog](../../prisma/migrations/020_gateway_catalog/migration.sql)，扩展旧调用表，建立目录、修订、路由、尝试、用量和结算表。保持 `agentId` 必填。
2. 在 `TAKO_MODELS=off`、`TAKO_MODEL_EXECUTION=0` 下升级全部读写实例、统计和后台任务。核对旧 Agent 调用、账单、x402 以及在途冻结。等待旧实例退出。
3. 执行 [021_gateway_targets](../../prisma/migrations/021_gateway_targets/migration.sql)，校验每行恰有一个目标，再放开 `agentId` 的非空限制。校验通过才允许模型写入。运行 `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code`，另查 `Invocation_one_target` 约束。
4. 保留旧调用主键和原报价。即使模型下线或报价过期，也不删除调用、修订、密钥关联或历史账本。进入新模型数据后，回退使用兼容读取版本。

## 3. 服务端开关与 Cuddler 路由

| 设置 | 行为 |
| --- | --- |
| `TAKO_GATEWAY_HOME=legacy` | 仅恢复旧首页。默认使用新首页 |
| `TAKO_PLAYGROUND=off` | 关闭调试入口和会话执行。旧网关协议保持原样。静态页中的导航随构建更新 |
| `TAKO_MODELS=off / pilot / public` | 默认关闭。`pilot` 仅读取 `TAKO_MODEL_PILOT_USERS` 中以逗号分隔的内部用户 ID。密钥调用按密钥持有者判断 |
| `TAKO_MODEL_EXECUTION=1` | 允许有效报价进入目录和调用。未配置或关闭时旧 Agent 可继续调用 |
| `TAKO_MODEL_PAID=1` | 允许客户报价或配置的上游成本非零的模型。关闭时 OpenRouter 还必须绑定明确带 `:free` 的变体，普通 ID 即使误填全零价格也不可发现或执行 |
| `TAKO_CUDDLER_ROUTES` | 精确匹配上游 ID、区域和提供方的 JSON 允许列表。读取失败或配置缺项时停用相关线路 |
| `TAKO_PROVIDER_<ALIAS>_URL / _KEY / _REGION` | 独立部署使用完整 HTTPS 聊天端点、服务端密钥与区域，发布时选择对应大写别名。仅非生产环境允许本机 HTTP |
| `CRON_SECRET` | 用于结算巡检。沿用现有后台任务的鉴权，凭据只放请求头 |

### 复用方式

[适配器](../../src/lib/gateway/router.ts) 沿用 Cuddler 的上游 ID 约定和环境变量名。应用独立运行，无需访问另一个项目的源代码或依赖目录。要复用凭据，在受控运行环境绑定已获授权的同一密钥版本。运行时只需授予所用密钥的读取权限。不要把值写进源码、构建参数、公开环境变量、发布表单、命令历史或网关用户的 API Key。

```dotenv
TAKO_MODELS=pilot
TAKO_MODEL_PILOT_USERS=<internal-user-id>
TAKO_MODEL_EXECUTION=1
TAKO_MODEL_PAID=0
TAKO_CUDDLER_ROUTES='{"z-ai/glm-5.3:free":{"region":"global","provider":"decart/fp4"},"openai/gpt-4o-mini":{"region":"global","provider":"openai"},"openai:gpt-4o-mini":{"region":"global"}}'
```

这是允许列表示例，不会发布任何模型。供应商的可用性每天都可能变化。先通过鉴权目录核实可选 ID，再检查 [模型端点](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model) 的提供方标签、输入输出价格、上下文、最大输出和支持参数。目录项仅是候选，不能代替实际准入测试。

| 上游标识 | 凭据和约束 |
| --- | --- |
| `vendor/model`、`vendor/model:free` | 使用 `OPENROUTER_API_KEY`。`provider` 必须是审定的端点标签。固定 `only`，禁用 fallback，要求支持请求参数，`data_collection=deny`。最高输入、输出价使用审定的每百万 token 成本，按次附加费上限为 0。`:free` 只接受零成本设置 |
| `openai:<id>`、`google:<id>`、`glm:<id>` | 分别读取 `OPENAI_API_KEY`、`GOOGLE_AI_API_KEY`、`GLM_API_KEY`，去掉前缀后直连相应兼容端点 |
| `xai:<id>`、`byteplus:<id>`、`ark:<id>` | 分别读取 `PLATFORM_XAI_PRIMARY_KEY`、`BYTEPLUS_SEEDANCE_API_KEY`、`SEEDANCE_API_KEY`。仅限已验证支持文本聊天与可信计量的服务 |
| `azure:<deployment>` | `AZURE_OPENAI_ENDPOINT`、`AZURE_OPENAI_KEY`、可选 `AZURE_OPENAI_API_VERSION`。使用部署名称和 `api-key` 请求头 |
| `selfhost:<id>` | `SELFHOST_INFERENCE_BASE_URL` 指向兼容 API 根路径，`SELFHOST_INFERENCE_KEY` 作为服务端认证 |
| 其他协议 | 不识别的前缀、Anthropic 原生 Messages、Vertex 原生认证、图像和视频任务不会静默改走另一家。可单独审定通过 OpenRouter 提供的文本模型 |

OpenRouter 的 `global`、`us`、`eu` 分别对应全球、美国和欧洲主机。区域访问取决于上游账号权限，失败时不改用全球主机。其他直连线路的区域是运营人员审核的部署属性，发布前需核验实际落点。路由字段含义参见 [OpenRouter 提供方选择与价格限制](https://openrouter.ai/docs/guides/routing/provider-selection) 和 [免费变体](https://openrouter.ai/docs/guides/routing/model-variants/free)。`data_collection=deny` 与 [零数据保留要求](https://openrouter.ai/docs/guides/features/zdr) 是不同的限制。

### 验证与发布

1. 在服务端绑定密钥后运行 `npm run check:router`。也可使用 `npm run check:router -- --free`，或在 `--` 后传入空格分隔的多个上游 ID。命令只读 [当前账号的模型目录](https://www.openrouter.ai/docs/api/api-reference/models/list-models-filtered-by-user-provider-preferences-privacy-settings-and-guardrails)，不发起推理、不写入数据库、不输出凭据。未找到所选模型时返回非零退出码。
2. 在隔离环境验证最终文本、输出上限、流结束、可信用量、费用、处理地域和使用权。按 [OpenAI 模型列表](https://developers.openai.com/api/reference/resources/models/methods/list)、[文本聊天](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 与 [OpenRouter 流式行为](https://openrouter.ai/docs/api_reference/streaming) 检查本适配器支持的子集。
3. 管理员进入 `/admin/gateway`。新建时可从列表选择服务端已绑定的 Cuddler 直连或自托管线路，自动填写别名、区域与内部 ID。列表在本机解析，不发外部请求，不返回端点或密钥，内部部署名不会用作公开 ID。已配置 OpenRouter 时可主动读取候选并选择已绑定项。也可以手填已安装的部署别名。填写稳定的 `model:vendor/name`、唯一详情 slug、提供方、上下文、最大输出、文本说明、上游成本、对外报价和 UTC 失效时间。OpenRouter 的输出参数选 `max_tokens`。导入成本不会自动填入售价。现场核验后才勾选确认，修改任一字段需重新确认。
4. [发布事务](../../src/lib/gateway/publish.ts) 要求初次 `expectedVersion=0`，后续匹配当前版本。稳定 ID、slug、提供方不能就地改名。每次发布生成新报价和绑定指纹。暂停提高版本号，阻止新调用。旧版本仍用于已有请求对账。仅轮换密钥可沿用绑定，改变端点、模型或提供方策略需要重新审核并发布。
5. 先用试点账号核对目录、密钥发现、调试、日志、冻结、扣费和供应商用量。验证停用、过期与非试点账号。生产需独立批准用量、成本和运营保障，最后才开放 `public`。不进行自动换模或跨线路重发。

## 4. 使用网关接口

使用自己的 TakoAPI 密钥请求 `GET /v1/models`。只返回持有者当前可调用的原生模型。目标详情中的代码样例会带上该目标的当前报价及费用上限。示例中的 `TAKO_BASE` 是网关根地址，末尾不带 `/v1`。本机演示须使用本机地址、该环境签发的网关密钥和该环境返回的 ID。构建独立预览时可将 `NEXT_PUBLIC_SITE_URL` 和 `NEXTAUTH_URL` 都设为预览站点地址，确保复制的代码和登录回跳指向同一实例。

```sh
curl --fail-with-body "$TAKO_BASE/v1/models" \
  -H "Authorization: Bearer $TAKO_KEY"
```

下面的 [Node.js 示例](../../src/lib/gateway/samples.ts) 使用 `openai` 包，演示**仅允许免费调用**的流式请求。先在模型详情确认支持流式，再将 `TAKO_MODEL` 设为完整模型 ID。没有免费模型时应停止。只替换个人测试配置，不把模型服务商的凭据交给客户端。

```js
import OpenAI from "openai"
import { randomUUID } from "node:crypto"

const api = new OpenAI({
  baseURL: process.env.TAKO_BASE + "/v1",
  apiKey: process.env.TAKO_KEY,
  maxRetries: 0,
})
const headers = {
  "Idempotency-Key": randomUUID(),
  "X-Tako-Free-Only": "1",
  "X-Tako-Max-USD": "0",
}
const { data, response } = await api.chat.completions.create({
  model: process.env.TAKO_MODEL,
  messages: [{ role: "user", content: "What is the capital of France?" }],
  max_tokens: 64,
  stream: true,
  stream_options: { include_usage: true },
}, { headers })
console.log(response.headers.get("x-request-id"))
for await (const chunk of data) {
  process.stdout.write(chunk.choices[0]?.delta.content ?? "")
  if (chunk.usage) console.log(chunk.usage)
}
```

### 在试点复测一条真实线路

[`check:relay`](../../scripts/check-model-call.ts) 通过网关调用**已发布的免费文本模型**。它与只读的 `check:router` 各自独立。先在预览环境关闭 `TAKO_MODEL_PAID`，确认运营侧上游成本为零、上下文足够且最大输出至少为 128。给测试进程单独注入普通用户的 `TAKO_KEY`，从当前模型详情示例中取得 `TAKO_MODEL` 和 `X-Tako-Price-Revision`。不要用供应商密钥作为 `TAKO_KEY`。

```sh
export TAKO_BASE='http://localhost:3000'
export TAKO_MODEL='model:huggingface/smollm2-135m-instruct'
export TAKO_PRICE_REVISION='<当前报价版本>'
npm run check:relay -- --json
# 仅在模型支持流式且第一步已核对通过时运行
npm run check:relay -- --stream
```

每条命令先查当前密钥可见的模型，再向指定 ID 发送一次固定英文问题。只接受 HTTPS 或本机回环地址。命令锁定报价版本、要求平台费用为零，拒绝重定向，没有自动重试。它只输出请求 ID、HTTP 状态和计量或失败阶段，不打印返回正文。若失败，先核对请求日志和供应商回执。每次重新执行都是一个新请求。客户端的零费用保护只约束对客费用，运营侧仍须核对供应商费用。

### 协议与出错处理

- `POST /v1/chat/completions` 先匹配完整的历史 Agent slug。未占用的 `model:vendor/name` 再进入[文本模型处理器](../../src/lib/gateway/chat.ts)。Agent 的消息、事件、MCP 和 x402 保留既有语义。模型分支只使用网关密钥和平台预付，暂不提供工具、图像、音频、MCP 或 x402。
- [请求与流校验](../../src/lib/gateway/adapter.ts)限定请求正文 4 MiB，`messages` 为 1–256 条，角色支持 `user`、`system`、`assistant`、`developer`。单条 `content` 为非空字符串，长度上限 256,000 个 UTF-16 代码单元。输出上限可用 `max_tokens` 或 `max_completion_tokens`，两者互斥，默认取 1,024 与模型上限中的较小值。仅在 `stream=true` 时可传 `stream_options.include_usage`。超出约定的字段直接报错。网页试调限一条 4,000 字符的用户消息。
- 原生模型建议每个逻辑请求提供 `Idempotency-Key`，取 1–128 个可打印的非空格 ASCII 字符。作用域为当前密钥、调用来源与聊天接口。重复提交返回 409 和原 ID，不保存或重播原文。相同内容对应 `already_submitted`，内容或报价变化对应 `idempotency_conflict`。先回查，确认确有新请求才生成新值。
- 付费接入先核对 `GET /api/catalog` 的 `revision`、`price`、`expiresAt` 及服务上限。`X-Tako-Price-Revision` 锁定版本，`X-Tako-Max-USD` 限制最高冻结金额，精度为六位美元小数。`X-Tako-Free-Only: 1` 要求最高冻结为零。网页试调同时提交版本和上限。报价变化后重新确认。
- 保存 `X-Request-Id`。鉴权等入库前的拒绝可能没有 ID。普通成功响应带 `X-Tako-Settlement`。流式请求要读到正常结束和 `[DONE]`，指定 `include_usage` 时，已结算的流另有用量事件。流开始后的错误通过事件返回，HTTP 200 不能单独证明完成。普通上游请求超时 30 秒，流式为 120 秒。
- 参数错误检查 400 或 413。身份与权限检查 401 或 403。402 检查可用余额，404 检查当前账号可用目录，409 复核报价或重复请求，429 查看 `Retry-After`。499 表示取消，502 表示上游未能正确完成，503 需区分未发送与结算待确认，504 表示超时或记录结果未知。先凭 ID 查看日志，再决定是否发起新的请求。

### 冻结与结算

[金额计算](../../src/lib/gateway/prices.ts)使用整数运算。价格按每百万 token 计。冻结按整个上下文允许的最高费用向上取整到微美元。输出较贵时，把最多可输出的 token 按输出价计算，其余按输入价。输入较贵时，全部按输入价计算。实际费用按已核实的两项用量乘价后相加，再统一四舍五入到微美元。

例如输入 $0.50、输出 $2.00，上下文 128,000，本次输出上限 512。最多冻结 **$0.064768**。若实际输入 1,200、输出 300，则扣 **$0.001200**，余下冻结释放。价格估算器按用户填写的预期用量计算，实际最高冻结另行展示。

| 结算状态 | 处理方式 |
| --- | --- |
| `DECLINED` | 记录已知的拒绝原因，未发起推理，无扣款 |
| `RESERVED` | [准入事务](../../src/lib/gateway/settlement.ts)复核模型版本、报价期限和密钥，建立请求、预留与单次尝试。免费请求无需冻结余额 |
| `SETTLED` | 请求正常完成，上游输入、输出均为正整数，合计准确且在上下文与输出上限内。非零金额借记一次，账本可按请求 ID 回查 |
| `REVIEW` | 文本完成但用量缺失、不合法、费用越界或冻结已过期。保留异常证据，不以猜测的用量收费 |
| `RELEASED` | 失败、取消或核对窗口到期，释放冻结。结果未知的请求保留 `outcome_unknown`，不会事后自动补扣 |

`Invocation.billedUsd` 为对客结算，`costUsd` 为按绑定费率和可信用量算出的上游成本估算，`RouteAttempt.reportedCostUsd` 单独保存 OpenRouter 回报的实际费用。未提供的费用留空。用供应商账单核对失败和取消请求的上游支出，尤其关注客户未扣款而上游已收费的情况。常规请求记录不存提示词、回答正文或完整密钥。

五分钟核对窗口从准入开始算。复用[已有结算与保留任务](../06-cron-schedule.md)，每十分钟处理最多 50 个到期结算，每天清除 90 天以前的上游关联 ID 和正文指纹。保留去重标识与账本关联。需要立即补跑时，用现有运维凭据调用 `POST /api/cron/gateway`。若连续满批，检查积压并继续运行。

## 5. 验证、放行和回退

### 本机验证记录

| 范围 | 2026-12-31 UTC 的结果 |
| --- | --- |
| 真实文本推理 | 在 Apple Silicon 上用 [MLX LM](https://github.com/ml-explore/mlx-lm) 运行 [SmolLM2 135M Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/tree/12fd25f77366fa6b3b4b768ec3050bf629380bac)。本机 HTTPS 提供兼容接口，Cuddler 路由 `selfhost:SmolLM2-135M-Instruct`。用 Node.js OpenAI SDK 发现模型、发出普通和流式请求，在中文网页登录后再发流式请求。问题为法国首都，回答为 Paris。三次均为 37 输入、8 输出 token，`SETTLED`、零借记。模型权重与本机推理服务不随应用分发 |
| Cuddler / OpenRouter | 用本地生产构建和独立试点库完成 GLM 免费流式、Mistral Small 4 普通与流式调用。三次均收到 `OK`，已逐笔核对上游用量、成本和网关结算。详见下方实测记录。生产线路保持关闭 |
| 隔离模拟上游 | 生产构建连接本机 HTTPS 测试端点。逐项执行页面生成的 cURL、Python、TypeScript 调用和 Agent A2A 示例。1,200 输入、300 输出的普通及流式调用各扣模拟余额 $0.001200。一次 502 释放，余额合计减少 $0.002400，最终冻结为零。未使用真实用户余额或外部支付 |
| 数据和计费 | PostgreSQL 16 的空库、旧版样本升级和互斥约束均通过。保留旧请求、密钥归属、在途冻结和账本。数据库结构比对无差异。[余额、冻结、借记、过期冻结、模型价差与重复借记](../../src/lib/ledgerReconciliation.ts)六项在两套预览库均为零异常 |
| 结算巡检 | 在另一套隔离库中，无凭据请求返回 401。授权巡检释放一条过期预留，将未知结果标为 `outcome_unknown`，清除 91 天前的上游请求 ID 和正文指纹，保留 89 天前的数据、去重标识与历史借记。重复执行不再变更记录，六项对账仍通过 |
| 访问与操作 | 验证仅 Agent、试点与公开三种状态，非试点不可发现私有模型。验证登录回到原目标、延迟会话加载、免费首调创建与复用密钥、用量到日志、日志到账本、撤销、管理员发布新版本和暂停。登录或打开深链不会自动发起调用 |
| 界面与语言 | 15 种语言和九档宽度，从 320 到 1,680 px。网关与控制台 1,674 个组合，扩展至场景、项目、Skills、收藏、投稿和个人中心后新增 1,215 个组合，共 2,889 个页面与视口组合。修正德文场景名及法文搜索表单后未再发现整页横向溢出。另核对 18 组评审在两种右侧版本、五档宽度下的 180 个组合 |
| 社区与发布 | 混合场景有三项托管服务及一个项目，API 目录仅三项。验证分组搜索、输入法与方向键、无脚本按范围查询、登录回跳、收藏与 JSON 草稿往返。管理员从本地线路选择器新建测试模型、更新价格、暂停，版本依次为 1、2、3。切换前可取消并保留未保存输入 |
| 中转复测命令 | `check:relay` 在 Node.js 22 用两种模式通过本机真实模型校验。另对模拟收费模型验证免费保护，网关返回 409，无上游尝试。此命令不会在 CI 发起外部请求 |
| 仓库检查 | 45 个测试文件、964 项通过，含 [路由](../../src/lib/gateway/__tests__/router.test.ts)、[金额与事件契约](../../src/lib/gateway/__tests__/contract.test.ts)、[社区与草稿](../../src/lib/gateway/__tests__/community.test.ts)、[复测命令](../../src/lib/gateway/__tests__/relay-cli.test.ts) 和 [数据库调用与结算](../../src/lib/gateway/__tests__/gateway.db.test.ts)。类型、Lint、安装器、Skills、密钥扫描、多语言、文档校验和生产构建通过 |

另从待交付文件提取干净副本，用 Node.js 22 重新执行 `npm ci`、生成 Prisma Client 并在无数据库和无模型凭据的条件下构建。共生成 543 个静态页面。Next.js 提示默认社交图片地址缺少 `metadataBase`。在生成的 HTML 中仅框架内部 `_not-found` 包含本机回退域名，正式页面由语言布局设置站点地址。部署时仍需检查自定义域和错误页预览。

### OpenRouter 真实中转验收

试点用户用自己的临时网关密钥从 `GET /v1/models` 发现模型，再向 `POST /v1/chat/completions` 发送固定消息 `Reply with just the word OK.`。每次请求锁定报价和单一提供方，禁止自动改道，保持 `data_collection=deny`。匿名访问返回 401，未加入试点的用户看不到这些模型。

| 实测模型与提供方 | 客户端响应 | 输入 / 输出 token | 上游费用（美元） | 隔离账本借记（美元） |
| --- | --- | ---: | ---: | ---: |
| `z-ai/glm-5.3:free` · Decart | SSE | 19 / 42 | 0 | 0 |
| `mistralai/mistral-small-2603` · Mistral | JSON | 22 / 2 | 0.0000045 | 0.000005 |
| `mistralai/mistral-small-2603` · Mistral | SSE | 22 / 2 | 0.0000045 | 0.000005 |

- **协议**　三次均为 HTTP 200，且仅有一次 `stop`。两条流各有一份最终用量和一个 `[DONE]`。GLM 曾在结束后随用量重复发送 `assistant` 角色、空文本和相同的结束原因。修正后同一线路通过。相同幂等键重放返回 409 和原请求 ID，上游尝试仍为一次。
- **回执**　通过仅服务端可见的 `RouteAttempt.upstreamRef` 查询 [OpenRouter 生成记录](https://openrouter.ai/docs/api/api-reference/generations/get-request-&-usage-metadata-for-a-generation)，逐笔核对模型、提供方、完成状态、两项原生 token 数和 `total_cost`。普通请求发出 `stream=false`，收到 `application/json`，但此次上游记录的 `streamed` 也为真。复查客户端模式时以实际请求、响应类型和事件序列为准。
- **计费**　两笔 Mistral 请求各限制输出 16 token。每百万输入和输出的测试报价分别为 $0.15 和 $0.60。上游原始费用共 **$0.000009**，保存在 `reportedCostUsd`。测试账本逐笔舍入到微美元，各借记一次，共 $0.000010。三次均为 `SETTLED`，无剩余冻结，六项对账零异常。
- **限制**　GLM 普通请求遇到 429，另一提供方因区域限制返回 403。受拒的请求均释放预留，无借记，未放宽区域或数据策略。测试后已暂停试点模型并撤销临时网关密钥。CI 只重放脱敏样本，无需外部模型凭据。

### 2027-01-01 上线前复核

- **回归验证**　46 个测试文件共 970 项通过。使用部署域名和代理请求头复查三条登录相关别名，检查 180 组设计对照和 420 个公开页面视图。覆盖模型到期释放、90 天元数据清理、流式失败记录及误填零价的保护。
- **免费线路**　固定 `recursive/flint-v1.1:free` 和 `recursive/bf16`，禁止改道和数据收集。普通请求 9 输入、29 输出，流式请求 9 输入、40 输出。两次均返回 `OK`，上游费用与平台结算均为零。重放同一请求没有再次调用上游。此处为隔离实测，实际可用性以生产目录和当前报价为准。
- **费用保护**　对外仅开放已通过普通和流式验收的免费变体时，保持 `TAKO_MODEL_PAID=0`。核对 `GET /v1/models`、目录和实际可执行范围相符。遇到上游限流时遵守 `Retry-After`。禁止自动切换到收费端点。
- **回查**　OpenRouter 响应正文里的生成 ID 优先于代理响应头里的跟踪 ID。Agent 流建立前就失败时也保存流式标记，在响应头中提供对应网关请求 ID。复查 [登录、注册与个人中心跳转](../../src/lib/__tests__/gateway-redirects.test.ts)时，应在代理后确认 `Location` 使用部署配置的站点域名。

### 在隔离环境复查

1. 按第 2 节创建**专用测试库**，设置 `TEST_DATABASE_URL` 和 `DATABASE_URL` 指向它。数据库测试会创建、更新和清理测试数据。未提供测试库时，部分数据库用例可能跳过。CI 示例见 [工作流](../../.github/workflows/ci.yml)。
2. 在仓库根目录执行下面各项。`check:secrets` 按 Git 跟踪的文件扫描。新文件须纳入检查范围。
3. 验证目录与实际调用时，先核对运营可见的上游候选、绑定和真实计量，再核对普通用户可见的接口。`check:router` 不会检验额度、真实执行或回执。

```sh
npm run check:gateway
npm run check:secrets
npm run check:i18n
npm run check:skill-assets
npm run check:installer
npm run typecheck
npm run lint
npm test
npm run build
```

浏览器复查使用仓库已有的 `puppeteer-core`。默认使用本机 Chrome，安装在其他位置时设置 `CHROME_PATH`。第一条只检查离线评审。第二条需要在另一个终端启动连接隔离数据库的本地应用，并将地址换成该实例的根地址。

```sh
npm run check:gateway-ui
TAKO_BASE=http://localhost:3000 npm run check:gateway-ui
```

[复查脚本](../../scripts/check-gateway-ui.mjs)用临时 Chrome 配置打开 18 组评审，切换参考、开发实拍和方案原型，确认图片可解码、链接可打开、页面适应五档宽度。指定本机地址时再检查 15 种语言下的七个公开页面、四档宽度、键盘搜索及关闭 JavaScript 后的项目查询。脚本不登录、不写测试数据、不发送推理请求。登录、发布、计费和实际模型另按下列验收路径检查。

先用专用账号运行 [D0–D8](05-delivery.md) 并保存版本、授权范围和证据。用 [activation-report.mjs](../../scripts/activation-report.mjs) 的两个 UTC 参数选取左闭右开区间。首密钥后 24 小时的完成率只统计观察满 24 小时的账号，保留历史 Agent 首调口径，并区分来源与收费方式。

发生价格不一致、用量缺失、重复扣费或权限问题时，先暂停相关模型。需要全局停止时关闭 `TAKO_MODEL_EXECUTION`，关闭 `TAKO_MODEL_PAID` 可单独停用有价或有成本的模型。保留请求明细、历史版本、结算巡检、支付回调和对账。静态导航、站点地图和外部缓存应随开关一同复核。退回兼容读写版本后，继续核对在途订单。不要用旧版必填 `agentId` 的代码读取含模型调用的库。

## 6. 工程实拍

[并排查看参考与开发实拍](review.html#1-app)　/　[真实模型流式结果](review.html#6-app)　/　[返回设计总览](README.md)

下表来自本地生产构建。画面使用简体中文、隔离测试账号与示例库存。仅「真实模型调试」连接本机实际推理，其余带有单价、余额、扣款或服务名称的画面使用测试数据。深色遮挡用于隐藏密钥选择框和请求里的密钥前缀。长页可打开原图查看，弹窗和部分页面保存当前视口。

| 界面 | 1,440 px | 390 px | 检查重点 |
| --- | --- | --- | --- |
| [网关首页](review.html#1-app) | [桌面](implementation/1440-home.webp) | [移动](implementation/390-home.webp) | 地址、请求路径、目标、价格和社区入口 |
| [仅托管 Agent](review.html#2-app) | [桌面](implementation/1440-agents-only.webp) | [移动](implementation/390-agents-only.webp) | 关闭模型后的首页首屏 |
| 快速搜索 | [桌面](implementation/1440-search.webp) | [移动](implementation/390-search.webp) | 输入 review，按组列出托管 Agent 与本地技能 |
| [API 目录](review.html#3-app) | [桌面](implementation/1440-catalog.webp) | [移动](implementation/390-catalog.webp) | 筛选可经网关调用的服务 |
| [模型详情](review.html#4-app) | [桌面](implementation/1440-detail.webp) | [移动](implementation/390-detail.webp) | API ID、能力、版本、价格和接入示例 |
| Agent 详情 | [桌面](implementation/1440-agent.webp) | [移动](implementation/390-agent.webp) | 原协议、技能、交互和接入示例 |
| [价格与估算](review.html#5-app) | [桌面](implementation/1440-pricing.webp) | [移动](implementation/390-pricing.webp) | 输入输出分开计价，展示单次及月度费用 |
| 匿名调试台 | [桌面](implementation/1440-playground.webp) | [移动](implementation/390-playground.webp) | 未登录的预览与登录入口 |
| [真实模型调试](review.html#6-app) | [桌面](implementation/1440-inference.webp) | [移动](implementation/390-inference.webp) | 本机 SmolLM2 通过 Cuddler 自托管路径返回流式文本和用量 |
| [API 文档](review.html#7-app) | [桌面](implementation/1440-docs.webp) | [移动](implementation/390-docs.webp) | 模型与旧 Agent 示例、参数和错误 |
| [接入工具](review.html#8-app) | [桌面](implementation/1440-install.webp) | [移动](implementation/390-install.webp) | 安装和桌面工具的接入路径 |
| [社区资源](review.html#13-app) | [桌面](implementation/1440-community.webp) | [移动](implementation/390-community.webp) | 项目、Skills、场景、发布和工具 |
| 场景 | [桌面](implementation/1440-scenario.webp) | [移动](implementation/390-scenario.webp) | 资源总数、可调用数及带筛选的 API 入口 |
| 我的收藏 | [桌面](implementation/1440-bookmarks.webp) | [移动](implementation/390-bookmarks.webp) | Agent 与技能分别查看 |
| 提交技能 | [桌面](implementation/1440-draft.webp) | [移动](implementation/390-draft.webp) | JSON 草稿导入后待确认的表单 |
| OpenClaw | [桌面](implementation/1440-openclaw.webp) | [移动](implementation/390-openclaw.webp) | 已审核技能及 Markdown 订阅 |
| [个人概览](review.html#9-app) | [桌面](implementation/1440-console.webp) | [移动](implementation/390-console.webp) | 余额、请求、支出与最近活动 |
| [免费首调](review.html#15-app) | [桌面](implementation/1440-trial.webp) | [移动](implementation/390-trial.webp) | 先确认消息，再创建密钥并试调 |
| [API 密钥](review.html#17-app) | [桌面](implementation/1440-keys.webp) | [移动](implementation/390-keys.webp) | 无有效密钥时的创建入口 |
| [用量](review.html#10-app) | [桌面](implementation/1440-usage.webp) | [移动](implementation/390-usage.webp) | 按日查看和下钻到当天日志 |
| [请求日志](review.html#11-app) | [桌面](implementation/1440-logs.webp) | [移动](implementation/390-logs.webp) | 筛选条件和请求状态 |
| 请求详情 | [桌面](implementation/1440-request.webp) | [移动](implementation/390-request.webp) | 关联输入输出、冻结、实际扣款与账本 |
| [余额与账单](review.html#12-app) | [桌面](implementation/1440-billing.webp) | [移动](implementation/390-billing.webp) | 平台预付余额与账本记录 |
| 模型中转管理 | [桌面](implementation/1440-admin.webp) | [移动](implementation/390-admin.webp) | 模型开关、版本、发布状态与暂停 |
| Cuddler 线路选择 | [桌面](implementation/1440-routes.webp) | [移动](implementation/390-routes.webp) | 选用已配置的自托管线路，区分公开 ID、内部 ID 和价格 |
| 发布模型 | [桌面](implementation/1440-publish.webp) | [移动](implementation/390-publish.webp) | 线路别名、上游 ID、成本与公开报价 |
