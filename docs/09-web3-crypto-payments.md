# 任务 9：Web3 / 加密货币支付接入方案（2026-12-22）

> 目标：给 TakoAPI **每一个涉及资金的环节**定出加密支付的接法，并说明先后顺序和前置条件。
> 状态：**2026-12-22 起按本文推荐项施工**，9A–9D 已上线，加密支付仍全部关闭；9E 等律师结论，9F 按需。§3.1、§3.2 已修复。
> 上线仍取决于 [§9 决策清单](#9-待决策清单) 的 C1（收款主体）与 C3（首批付费 agent）。
> 基线：`main` @ `d8613b80`。外部资料查阅于 2026-12-22，链接附在对应位置；标 ⚠️ 的只有二手来源或搜索摘要，没有核对到原文。

---

## 1. 结论

1. **两条通道覆盖所有环节，只收 USDC，先只上 Base。**
   - 人充值：**托管收银台**（首选 Coinbase Business Checkouts），到账后写入现有 USD 余额。
   - agent 按次付费：**x402**，在网关上直接用 HTTP 402 收款，不需要账号和 API key。
2. **账本继续以 USD 计价。** 加密货币只是入金方式，不引入多币种余额，不发币，不写合约。
3. **服务端不保存任何私钥。** 收款只需要一个地址；给发布者打款交给持牌服务商。
4. **现在先不要写支付代码。** 线上 52 个可调用 agent **全部是 FREE**（[registry](https://takoapi.com/api/registry?format=json&kind=HOSTED&limit=1000) 实测），用户充了钱也没有地方花。第一个付费 agent 上架之前，多一种支付方式不会带来收入。
5. **有两个现存计费 bug 必须先修**（§3，本地已复现）：失败的任务照样扣费；并发调用会把余额扣成负数。x402 会复用同一套判定，不修就会把错误搬到链上，而链上付款没有撤销。
6. **收款主体在哪个国家决定能用哪家服务商，也决定能不能做。** 这是第一个要回答的问题（C1）。

---

## 2. 资金环节全景

| # | 环节 | 现状（代码） | 加密方案 | 阶段 |
|---|---|---|---|---|
| P1 | **余额充值** | PayPal：[`topup/route.ts`](../src/app/api/billing/topup/route.ts) → `return` / `webhook` → [`captureAndCredit`](../src/lib/topup.ts) → [`applyTopUp`](../src/lib/billing.ts) | 托管收银台，USDC / USDT 付款，USDC 结算 | 9B |
| P2 | **网关按次扣费** | 三条路由：[`message`](../src/app/v1/agents/[slug]/message/route.ts)、[`stream`](../src/app/v1/agents/[slug]/stream/route.ts)、[`chat/completions`](../src/app/v1/chat/completions/route.ts)。先 `reserveCredit` 预占，成功后扣余额 | x402 `exact`，先做非流式 | 9C |
| P3 | **MCP `invoke_agent`** | [`mcp/tools.ts`](../src/lib/mcp/tools.ts) 转调 P2，必须带 key | x402 的 MCP 传输 | 9D |
| P4 | **给发布者结算** | **没有实现**。只有 `LedgerType.PAYOUT` 枚举和一个界面标签；没有 `Payout` 表，也没有分成字段 | USDC 打款，走持牌服务商 | 9E |
| P5 | **退款** | **没有实现**。只有 `REFUND` 枚举 | 调服务商退款 API，原路退回 | 9B |
| P6 | **定价录入与展示** | [`submit-agent`](../src/app/[locale]/submit-agent/page.tsx)、[`AgentCard`](../src/components/ui/AgentCard.tsx)、[`registry`](../src/app/api/registry/route.ts)、`/docs` | 继续标 USD，增加 `paymentMethods` 字段 | 9C |
| P7 | **上游 agent 自己收费** | 网关不转发上游的付款响应头，x402 agent 接进来也付不了款 | 透传，由调用方直接付给上游 | 9D |
| P8 | **BYOK 抽成** | 只有 `byokSupported` 字段，没有计费 | 不单独做，沿用 P1 余额 | — |

人工加减额在后台「用户」页操作（`src/lib/creditAdjustment.ts`）：账本、余额、`AdminLog` 同一事务写入，同一请求重复提交只生效一次，不能扣掉进行中调用已预占的额度。原来的 `grantCredit()` 没有调用方，已删除。

---

## 3. 动工前必须处理的现存问题

### 3.1 ✅ 已修复：失败的任务照样扣费

本地用 mock 上游实测 `/v1/agents/{slug}/message` 和非流式 `/v1/chat/completions`，单价 $0.02，两者结果相同：

| 上游返回的 A2A 任务状态 | 实际扣费 | 应该 |
|---|---|---|
| `completed` | $0.02 | $0.02 |
| `failed` / `rejected` | **$0.02** | 0 |
| `input-required` / `auth-required` | **$0.02** | 0（任务还没开始干活） |

原因：扣费条件只看 `!errorCode && status < 400`，读到了 `taskState` 但没有用它。README 承诺「a call that fails … is not charged」，与实际不符。

对加密支付的影响更大：[x402 的 A2A 传输](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/a2a.md)正是用 `input-required` 表示「请先付款」。不修的话，上游要求付款时我们会先收用户一次钱。

**修复**：[`isBillableOutcome`](../src/lib/billing.ts) 统一判定，三条路由（含流式）共用，x402 也用它。`failed`、`rejected`、`canceled`、`input-required`、`auth-required`、`unknown` 不收费；`submitted`、`working` 仍收费，因为 agent 已接单。

### 3.2 ✅ 已修复：并发透支

余额只够 1 次调用，并发 10 次，**10 次全部成功，余额变成 -$0.18**。当时的 `checkCreditPreflight` 在注释里承认了这个竞态，但上限只有每 key 每分钟 120 次的限流。

**修复**：`reserveCredit` 在调用上游前，用一条 SQL 同时完成「可用额度 = `balanceUsd - heldUsd` 够不够」的判断和预占（`CreditHold` 一行）；结算或失败时在同一事务里释放。

- 预占不改 `balanceUsd`，所以「余额 = 账本合计」始终成立；另有「`heldUsd` = `CreditHold` 合计」。
- 实例中途崩溃时，预占在「上游超时 + 60 秒」后过期，下次额度不足时自动清理。
- **预占失败时拒绝调用（503），不再放行。** 以前余额读取出错会放行，而高并发恰好会触发这类错误。
- 预占必须是单条语句。第一版用了交互式事务，等锁时占着连接；生产每个实例只有 2 个连接，结算因此超时，出现「调用成功但没扣到钱」。

实测（正式构建、2 个连接、四种调用方式）：并发 60 次、余额够 5 次时，恰好成功 5 次且全部扣费。

**顺带修复的两个问题**：
- `chat/completions` 流式：上游单独发来一个不含文字的分块（如开头的 `working`）时，响应会永远挂住。
- 流式：客户端在响应头返回前断开时，调用记录一直停在未结算。

### 3.3 充值幂等依赖 PayPal，换服务商就失效

`captureAndCredit` 先查 `providerRef` 再写入，两步之间没有数据库约束（`LedgerEntry.providerRef` 没有唯一索引）。PayPal 下不会出事，因为同一订单 PayPal 只允许 capture 一次。加密收银台只发「已到账」通知，**没有这道互斥**，webhook 重投和轮询同时到达就会入账两次。§6 的 `PaymentIntent` 用状态的条件更新解决。

### 3.4 其他缺口

- **服务条款、隐私政策和退款政策是草稿**：`/terms`、`/privacy`、`/refunds` 已写好，但没有经过律师审阅，也没有运营者信息。在 `src/lib/legal.ts` 填写 `OPERATOR` 之前，页面会注明「暂定」、不被索引，也没有入口链接。接收付款前必须补上，服务商开户审核通常也会看。
- ✅ **Node 22**：`Dockerfile`、`Dockerfile.sync`、`.nvmrc` 已从停止维护的 Node 20 升级，CDP 的[卖家指南](https://docs.cdp.coinbase.com/x402/seller/quickstart)要求 22 以上。
- **`PER_TOKEN` 实际按次收费**（`units` 恒为 1）。在接入真实计量之前，不要让它走 x402。

---

## 4. 选型

### 4.1 充值（P1 / P5）

| | **Coinbase Business Checkouts**（首选） | PayPal Pay with Crypto | Stripe 稳定币 |
|---|---|---|---|
| 商户所在地 | ⚠️ 第三方称仅[美国和新加坡](https://bcon.global/coinbase-commerce-alternatives/)，需开户确认 | [仅美国](https://developer.paypal.com/crypto) | [美国已开放；欧盟、香港、瑞士、墨西哥为私测](https://docs.stripe.com/payments/stablecoin-payments) |
| 买家付什么 | [USDC / USDT](https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/accept-x402-payments) | 约 100 种币 | USDC 为主 |
| 我们收到 | USDC | 美元，进现有 PayPal 余额 | 本币，进 Stripe 余额 |
| 费率 | [创建付款链接时才显示](https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/overview) | [1.5%](https://www.paypal.com/us/business/paypal-business-fees)（2026-08-01 起） | [1.5%](https://stripe.com/pricing/local-payment-methods) |
| 退款 | API，支持部分退款 | API，[以 PYUSD 退回](https://developer.paypal.com/crypto) | API，退回原钱包 |
| agent 能自己充值 | ✅ 每个订单附带 `x402_url` | ❌ | 需另接 MPP |
| 接入量 | 新增一个服务商 | 改现有 PayPal 代码 | 新增一个服务商 |

**选 Coinbase 的理由**：同一个订单同时给人一个付款页、给 agent 一个可编程付款地址，P1 一次做完两种用户。同类产品 [OpenRouter 的加密充值](https://openrouter.ai/docs/guides/crypto-api)用的也是它，收 5% 手续费，最低 $5，且加密付款[不可退款](https://openrouter.ai/docs/faq)。

**什么时候改选别的**：
- 主体在美国，且希望不碰 USDC、不增加服务商 → PayPal Pay with Crypto。
- 主体在欧盟、香港、瑞士 → 申请 Stripe 私测。

> **PayPal 不是打开开关就能用。** 加密订单必须设 [`ORDER_COMPLETE_ON_PAYMENT_APPROVAL`](https://developer.paypal.com/docs/checkout/apm/crypto/orders-api/)，由 PayPal **自动 capture**。我们的 `captureAndCredit` 会再调一次 capture，报错后返回 `failed`，**钱收了但不入账**；而 webhook 只处理 `CHECKOUT.ORDER.APPROVED`，不处理真正的到账事件 `PAYMENT.CAPTURE.COMPLETED`。两处都要改，创建订单时还要传买家姓名。

**不采用**：旧版 Coinbase Commerce（API 已停用，OpenRouter 的对应接口现在返回 410）；自建收款地址加链上监听（要自己处理私钥、确认数、少付多付和制裁筛查，没有对应收益）。

### 4.2 网关按次付费（P2 / P3 / P7）：x402

[x402 v2](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md) 用 HTTP 402 完成报价和付款，对 [HTTP](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md)、[MCP](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md)、[A2A](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/a2a.md) 都有传输规范，正好是 TakoAPI 的三个入口。

| 选择 | 决定 | 理由 |
|---|---|---|
| 结算服务（facilitator） | [CDP](https://docs.cdp.coinbase.com/x402/seller/facilitator) | 内置 OFAC / KYT 筛查；每月前 1,000 笔免费，之后每笔 $0.001 |
| 网络与币种 | Base + USDC | CDP 三种方案都支持；买家不需要持有 gas。Solana 留到有需求再加 |
| 付款方案 | `exact` | 适合固定单价。USDC 有 6 位小数，和 `unitPriceUsd Decimal(12,6)` 一一对应，没有舍入 |
| 付款时序 | `authorization`（先验证、再调用、后结算） | 失败时不结算，保住「失败不收费」。另一种 `upfront` 先收钱，失败要在协议外退款 |
| 代码 | 官方 SDK `@x402/core`、`@x402/evm` | 不手写。一项[针对 15 家 facilitator 的研究](https://arxiv.org/abs/2607.19545)发现每家都有违反安全规则的实现 |

**单价太低时不划算**（超出免费额度后，每笔 $0.001 由平台承担）：

| 单价 | $0.005 | $0.01 | $0.02 | $0.10 | $1.00 |
|---|---|---|---|---|---|
| 结算成本占比 | 20% | 10% | 5% | 1% | 0.1% |

所以 **x402 `exact` 只对单价 ≥ $0.02 的 agent 开放**，更便宜的走余额。以后量大了再上 [`batch-settlement`](https://github.com/x402-foundation/x402/blob/main/specs/schemes/batch-settlement/scheme_batch_settlement.md)（每张凭证 $0.0001）。

**MPP 暂不做。** Stripe 与 Tempo 推出的 [Machine Payments Protocol](https://mpp.dev/faq) 同样基于 402，还支持银行卡；OpenRouter 已经用它[让 agent 购买额度](https://openrouter.ai/api/v1/credits/purchases/setup)。它与 x402 的 `exact` 兼容，以后可以加在同一个端点上，不影响现在的选择。

### 4.3 发布者结算（P4）

| 方案 | 做法 | 评价 |
|---|---|---|
| **A. 平台代收，定期打款**（建议） | 收入记在发布者名下，按月通过持牌服务商打 USDC | 能抽成、能退款；需要代收协议、身份核验和税务资料 |
| B. 直接付给发布者 | x402 的 `payTo` 填发布者钱包 | 平台不碰钱，但 Base 上 `exact` 只有一个收款方，**收不到平台费**，也无法代为退款 |

打款服务候选：[Stripe Connect 稳定币打款](https://docs.stripe.com/connect/stablecoin-payouts)（美国平台，私测）、[Coinbase Transfers](https://docs.cdp.coinbase.com/payments/transfers/overview)（需商务联系）。

> **现状提醒**：发布者今天就可以在 `/submit-agent` 填收费价格，但平台没有任何「欠发布者多少钱」的记录。在 P4 上线之前，收费 agent 只应是**自营的，或已签线下协议的**。

---

## 5. 流程设计

### 5.1 充值

```
Dashboard ──POST /api/billing/topup {amountUsd, rail}──▶ 写 PaymentIntent(CREATED)
                                                         创建 Checkout（X-Idempotency-Key = intent.id，metadata.intentId）
          ◀──────────── 付款链接 ────────────────────────
用户在 Coinbase 页面付款
Coinbase ──webhook checkout.payment.success──▶ 验签 → 重新 GET 订单确认 COMPLETED 与金额
                                               → 同一事务：PaymentIntent 置 SETTLED + applyTopUp
对账任务 ──每 10 分钟扫 PENDING──────────────▶ 走同一个入账函数（webhook 丢失时兜底）
```

- **跳回页面不等于到账。** 用户返回时订单可能仍是 `ACTIVE`，[官方要求](https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/webhooks)以 webhook 或查询结果为准。界面要有「等待链上确认」状态，不能直接显示成功。
- 入账金额取**服务商返回的实际金额**，与 `PaymentIntent` 不一致就停下报警，不自动入账。
- `rail` 缺省为 `paypal`，现有前端不受影响。

### 5.2 网关 x402

```
无 key、无付款 ──▶ 免费 agent：401（维持现状，避免绕过 key 限流）
                   付费 agent：402 + PAYMENT-REQUIRED（base64 报价）
有 key、余额不足 ─▶ 402，响应体不变，额外带上 PAYMENT-REQUIRED
带 PAYMENT-SIGNATURE：
  1. 用当前单价在服务端重新生成报价，与 accepted 逐项比对，不符则重新返回 402
  2. facilitator /verify
  3. 写 X402Payment(CLAIMED)，唯一键 (network, asset, payer, nonce)，冲突则 409 ◀ 必须在调上游之前
  4. 调用上游 agent
  5. isBillableOutcome 为否 ─▶ 不结算，置 VOID，返回上游结果
     为是 ─▶ facilitator /settle ─▶ SETTLED，返回结果 + PAYMENT-RESPONSE
```

关键点：

- **第 3 步防重放。** 同一签名并发提交时，`/verify` 对每个请求都会通过，因为链上还没有动账。[一项针对 x402 的安全分析](https://arxiv.org/abs/2605.30998)把「重复结算竞态」和「跨资源替换」列为主要缺陷。唯一键解决前者，第 1 步的服务端报价解决后者。
- **签名有效期要长于调用时间。** 上游超时 30 秒，`maxTimeoutSeconds` 设 120，否则调用成功后签名已经过期。
- **`settlement_pending` 不是失败。** [CDP 明确要求](https://docs.cdp.coinbase.com/x402/seller/settlement-pending)此时不能让买家重新付款，否则可能重复收费。处理：单价 ≤ $1 时先返回结果，记为 `PENDING` 交给对账任务；超过 $1 的 agent 暂不开放 x402。
- **结算失败**：不返回上游结果，回 402 并在 `PAYMENT-RESPONSE` 写明原因。损失上限是一次上游调用。
- **流式暂不支持 x402。** 响应头要在内容之前发出，而流结束前还不知道能不能结算。`stream` 路由返回 402 时提示改用 `/message` 或余额。
- **限流**：验证前按 IP，验证后按付款地址。
- **CORS**（[`next.config.ts`](../next.config.ts)）：`Allow-Headers` 加 `PAYMENT-SIGNATURE`，新增 `Expose-Headers: PAYMENT-REQUIRED, PAYMENT-RESPONSE`。否则浏览器客户端读不到报价。

### 5.3 MCP 与上游收费

- **MCP**：`invoke_agent` 把网关的 402 转成 `isError: true` 加 `structuredContent`，并接收 `_meta["x402/payment"]`。[`McpTool.invoke`](../src/lib/mcp/tools.ts) 现在只能返回字符串，需要改成结构化结果。
- **上游自己收费的 agent**：`Agent` 增加 `paymentMode: PLATFORM | UPSTREAM_X402`。后者由网关原样转发付款头和 A2A 的 `x402.payment.*` 元数据，平台不收费、不经手资金。识别依据是 AgentCard 里的 [a2a-x402 扩展声明](https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2/spec.md)，导入时目前没有读取。

---

## 6. 数据模型（草案）

```prisma
enum PaymentRail   { PAYPAL  COINBASE_CHECKOUT }
enum PaymentStatus { CREATED  PENDING  SETTLED  FAILED  EXPIRED  REFUNDED }
enum X402Status    { CLAIMED  PENDING  SETTLED  VOID  FAILED }

model PaymentIntent {                       // 一笔充值订单（P1 / P5）
  id           String        @id @default(uuid()) // 兼作 Coinbase 幂等键，要求 UUID v4
  userId       String
  rail         PaymentRail
  providerRef  String?                      // PayPal order id / Checkout id
  amountUsd    Decimal       @db.Decimal(14, 6)
  feeUsd       Decimal       @db.Decimal(14, 6)
  asset        String?                      // USDC / USDT
  network      String?                      // CAIP-2，如 eip155:8453
  txHash       String?
  status       PaymentStatus @default(CREATED)
  createdAt    DateTime      @default(now())
  settledAt    DateTime?
  @@unique([rail, providerRef])
  @@index([status, createdAt])
}

model X402Payment {                         // 一次按次付款（P2 / P3），没有账号也能记录
  id           String     @id @default(cuid())
  network      String
  asset        String
  payer        String
  nonce        String
  payTo        String
  amountUsd    Decimal    @db.Decimal(14, 6)
  agentId      String
  invocationId String?    @unique
  userId       String?                      // 同时带了 key 时用于归属
  txHash       String?
  status       X402Status @default(CLAIMED)
  createdAt    DateTime   @default(now())
  settledAt    DateTime?
  @@unique([network, asset, payer, nonce])  // 防重放
  @@index([status, createdAt])
}
```

- **入账防重**：`updateMany({ where: { id, status: { in: [CREATED, PENDING] } }, data: { status: SETTLED } })`，返回 1 才在同一事务里写账本。
- **x402 不写 `LedgerEntry`。** 那张表的 `userId` 必填，且与 `CreditBalance` 逐用户对平，匿名付款放进去会破坏对账。
- 因此 [analytics-plan §7.4](analytics-plan-2026-08-21.md) 的「营收只从 `LedgerEntry` 数」要改为 **`LedgerEntry` + `X402Payment(SETTLED)`**；其中 `Σ Invocation.billedUsd = -Σ DEBIT` 的检查要排除 x402 调用。
- **发布者收入必须与充值余额分开存放。** 充值余额只能消费、不能提现。一旦可以提现，它的法律性质会变（§7）。
- 迁移只做新增，按 [HANDOFF §5](agent-marketplace/HANDOFF.md) 用 `db execute` 应用到生产。

---

## 7. 合规

> 以下是工程侧整理的风险点，**不是法律意见**。标「需律师」的，上线前要有书面结论。

| 地区 | 事实 | 对我们的要求 |
|---|---|---|
| **中国大陆** | [银发〔2026〕42 号](https://www.pbc.gov.cn/tiaofasi/144941/3581332/2026020619591971323/index.html)（2026-02-06）：虚拟货币相关业务属非法金融活动；境外主体不得非法向境内主体提供相关服务；互联网企业不得为其提供展示、营销和付费导流 | 对大陆 IP 关闭加密入口；`/zh` 页面不宣传。**若运营者或主体在大陆：需律师，结论出来之前不上线** |
| **美国** | [31 CFR 1010.100(ff)(5)(ii)](https://www.law.cornell.edu/cfr/text/31/1010.100) 对「为自己销售的服务收款」和支付处理商有排除，但要看具体事实；同条对单日不超过 $2,000 的封闭式预付额度也有排除 | P1、P2 风险较低；**P4 代收再打款是主要风险点，需律师**。给单个账户余额设 $2,000 上限 |
| **美国 GENIUS 法案** | [法案文本](https://www.congress.gov/119/plaws/publ27/PLAW-119publ27.htm)：最迟 2027-01-18 生效；[OCC](https://www.occ.gov/news-issuances/news-releases/2026/nr-occ-2026-92.html) 与 [FDIC](https://www.fdic.gov/news/press-releases/2026/fdic-board-approves-final-rule-implementing-genius-act) ⚠️ 已出最终规则。约束对象主要是发行方和数字资产服务商 | 只收 USDC，不自行兑换，跟踪后续规则 |
| **欧盟** | MiCA 过渡期 [2026-07-01 结束](https://www.zyphe.com/resources/news/mica-transitional-period-ends-july-2026) ⚠️ | 不提供托管、兑换和转账，只通过持牌服务商收款 |

其他：

- **制裁筛查**由 Coinbase 和 CDP 完成；P4 打款前要对收款方单独筛查。
- **退款只退回原付款钱包**，不接受用户另填地址，避免被用来洗钱。
- **记账**：每笔保存美元金额、币种、网络、`txHash` 和时间。
- **地理限制需要可靠的国家信息。** 语言不能代替地区。生产环境用访客的 IP 地址查随代码发布的地址表（[`cn-ranges.json`](../src/lib/geo/cn-ranges.json)），不向第三方发送访客地址：
  - 地址取自 `X-Forwarded-For` 里由我们自己的入口写入的那一项，调用方伪造不了；经 MCP 转发的调用按真正的调用方判断；
  - 地址表来自 [APNIC 的分配记录](https://ftp.apnic.net/stats/apnic/delegated-apnic-latest)，只收大陆（`CN`），不含港澳台；内网、保留地址和查不出来源的地址一律不提供；
  - 它说明地址**分配给了谁**，不保证人在哪里。VPN 和中国公司在境外登记的地址识别不出来，换成负载均衡的国家信息也一样；
  - 分配会变动，每 3–6 个月运行一次 `node scripts/update-cn-ranges.mjs`，看过差异后提交并部署。

---

## 8. 分阶段计划

沿用现有约定：每阶段完成后停下验收。

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **9A 前置**（不含加密） | 修 §3.1、§3.2；`isBillableOutcome` 单测；管理员加额入口；条款与退款政策页；Node 22；每日账本对账 | 5 种任务状态扣费正确；并发 10 次、余额够 1 次时只成功 1 次；**至少 1 个付费 agent 上架并有真实调用** |
| **9B 充值** | `PaymentIntent`；`rail` 抽象；Coinbase Checkouts 创建、webhook、退款；对账任务；Dashboard 加支付方式和「等待确认」；15 个语言文件 | [沙盒](https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/sandbox)走通付款、过期、退款；同一 webhook 重投 5 次只入账 1 次；关掉 webhook 后由对账补上；PayPal 流程无回归 |
| **9C 网关 x402** | `src/lib/x402.ts`；`message` 与非流式 `chat/completions`；CORS；registry 与 `/docs` 展示付款方式 | Base Sepolia 上无 key 完成一次付费调用；同一签名并发 10 次只调上游 1 次；上游失败时链上无扣款；模拟 `settlement_pending` 不重复收费 |
| **9D MCP 与透传** | MCP 传输；`UPSTREAM_X402`；登记到 [Bazaar](https://docs.cdp.coinbase.com/x402/seller/get-discovered) | MCP 客户端完成一次付费工具调用 |
| **9E 发布者结算** | 收入账、`Payout`、身份与税务资料、打款 | 律师结论到位；收入、打款、平台费三方对平 |
| **9F 按需** | Solana、`batch-settlement`、流式、MPP | 有真实需求再启动 |

**9A 进度（2026-12-25）**：已上线，迁移已应用，`takoapi-ledger-reconcile` 已建立。还需要：

- 为 `event="ledger_reconciliation"`、`severity="ERROR"` 配告警（见 [06](06-cron-schedule.md)）；
- 填写 `OPERATOR`，并请律师审阅三个条款页；
- 验收标准中的「至少 1 个付费 agent 上架并有真实调用」尚未满足（C3）。

9B 与 9C 互不依赖。若首批付费 agent 的调用方主要是其他 agent，可以先做 9C。

**9B–9D 进度（2026-12-25）**：代码已上线，迁移 `016`–`018` 已应用，`takoapi-payments` 和 `takoapi-x402-reconcile` 已建立。**加密支付仍然关闭**：生产环境没有 CDP 密钥，也没有打开 `X402_ENABLED`。

入账、退款、x402 结算和对账的 SQL 都在真实 Postgres 上测过，付款流程用模拟的 PayPal、Coinbase 和 facilitator 跑过端到端。**没有连过真实的 Coinbase、PayPal 沙盒，也没有结算过一笔真实的 x402 付款**，见下面的「手工验收」。开启前还需要：

- 填写 `OPERATOR`；
- 把 CDP 密钥存入 Secret Manager；
- 至少一个单价在 $0.02–$1.00 之间的 agent（C3）；
- 完成手工验收。跳过的话，第一笔真实付款就是首次完整验证，先由自己付一笔最小金额并确认到账；
- 在 PayPal 后台核对旧的电子支票（eCheck）付款：旧版本在钱到账前就入账，新代码不会回头找出它们。

**配置**：密钥进 Secret Manager，其余为普通环境变量。先创建密钥再绑定到服务，绑定不存在的密钥会让部署失败。

| 变量 | 用途 | 缺省行为 |
|---|---|---|
| `TAKO_COUNTRY_HEADER` | 可选。改用负载均衡写入的国家代码，填请求头名称。设置前先把 Cloud Run 的入口限制为 `internal-and-cloud-load-balancing`，否则调用方可以直连 `run.app` 地址，自己填国家代码 | 按 IP 地址表判断，见 [§7](#7-合规) |
| `TAKO_TRUSTED_PROXIES` | 调用方地址在 `X-Forwarded-For` 里是倒数第几个，按 IP 的限流用它。**加负载均衡时必须同时设为 `2`**，否则所有人共用负载均衡器的地址，也就共用一份额度；同样要先限制入口 | `1`，适合直连 Cloud Run |
| `TAKO_CRYPTO_BLOCKED_COUNTRIES` | 不提供加密支付的国家，逗号分隔。地址表只认得 `CN`：没有设 `TAKO_COUNTRY_HEADER` 时填入其他国家，会对**所有人**停止提供，并记 `crypto_country_config` | `CN` |
| `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET`（密钥） | Checkouts 与 facilitator 鉴权 | 不显示加密充值；x402 只能用测试网 |
| `COINBASE_WEBHOOK_SECRET`（密钥） | webhook 验签 | 拒绝所有 webhook，只靠对账补上 |
| `COINBASE_CHECKOUTS_URL` | 改用沙盒 `https://business.coinbase.com/sandbox/api/v1/checkouts` | 正式环境 |
| `TAKO_CRYPTO_TOPUP_PAUSED` | 停止新的加密充值，已开始的付款和退款照常完成 | 不暂停 |
| `X402_ENABLED` | x402 总开关 | 关 |
| `X402_PAY_TO` | 在 **Base** 链上收 USDC 的地址，`0x` 格式。自己保管密钥的钱包（如 OKX Web3 钱包），或交易所为「USDC、Base 网络」给出的充值地址。OKX 显示的 `XKO…` 是 X Layer 的写法，要换成 `0x…`，后面 40 位不变；如果它是交易所的 X Layer 充值地址，则不能用于 Base | 不启用 |
| `X402_NETWORK` | `eip155:84532` 测试 / `eip155:8453` 生产 | 本地为测试网；`NODE_ENV=production` 时**不启用**，并记 `x402_config` ERROR |
| `X402_FACILITATOR_URL` | 测试用 facilitator，主网下拒绝使用 | 有 CDP 密钥用 CDP，否则用公共测试服务 |
| `X402_BASE_RPC_URL` / `X402_BASE_SEPOLIA_RPC_URL` | 对账读链用的节点 | 公共节点 |
| `X402_BAZAAR_LISTING` | 允许 facilitator 把端点登记到公开目录 | 不登记 |

测试网开发可以用公共 facilitator `https://x402.org/facilitator`（实测支持 Base Sepolia 的 `exact`），不需要任何账号。

**只开 x402、不开加密充值**：两者共用 `CDP_API_KEY_*`，要同时设 `TAKO_CRYPTO_TOPUP_PAUSED=true`，否则加密充值也会打开。

**回滚**：设 `TAKO_CRYPTO_TOPUP_PAUSED=true` 停止新的加密充值，关闭 `X402_ENABLED` 停止 x402。**不要用移除 CDP 凭据的方式停用**，否则已开始的付款无法查证。两个对账任务要继续运行，直到没有未决付款。

**监控**：按日志里的 `event` 配告警，不要自己按 `PENDING` 时长判断。各种付款的正常时长不同：加密充值最长 1 小时，PayPal 电子支票可达两周，超时与否由代码判断。

| `event` | 含义 | 处理 |
|---|---|---|
| `payment_unresolved` | 付款过了应有结果的时间仍未决 | 到服务商后台查这一笔 |
| `payment_mismatch` | 已收款但与订单不符，**没有入账** | 人工核对后用管理员加额补上，或退款 |
| `refund_refused` / `refund_unknown` / `refund_unrecorded` | 退款被拒 / 结果未知 / 服务商有我们没记录的退款 | 人工核对 |
| `payment_webhook_rejected`、`payment_provider_error` | 持续出现说明密钥或配置有误 | 检查 webhook 密钥与 CDP 凭据 |
| `payment_sandbox_in_production` | 生产环境在用沙盒，测试币会换成真实余额 | 立即移除 `COINBASE_CHECKOUTS_URL` |
| `x402_config`（ERROR） | x402 已打开但配置不全，没有启用 | 按消息内容补配置 |
| `crypto_country_config`（ERROR） | 要求屏蔽的国家里有地址表不认得的，加密支付已对所有人停止 | 改 `TAKO_CRYPTO_BLOCKED_COUNTRIES`，或改用 `TAKO_COUNTRY_HEADER` |
| `x402_verify_unavailable`、`x402_claim_failed` | facilitator 或数据库不可用，付款被拒，买家没有被扣款 | 查服务状态 |
| `x402_settle_failed`（ERROR，`reason` 为 `facilitator_refused_*`） | facilitator 在处理付款前就拒绝了我们：凭据失效、额度用完或账户缺少付款方式。每一笔都会失败，买家没有被扣款 | 到 CDP Portal 查账户 |
| `x402_settle_pending` 持续出现 | 结算没有明确结果，答复已交给买家，等对账查证 | 查 facilitator 状态；对账仍查不到时看 `x402-reconcile` 的日志 |
| `x402_settle_failed` 占 `x402_settled` 的比例超过 2% | 已经调用了 agent，但没收到钱，结果也没有交给买家 | 查 `reason`，必要时关闭 `X402_ENABLED` |

`takoapi-x402-reconcile` 在有付款卡住时返回 500，给调度任务的失败也配一条告警。

**手工验收**（需要自己的账号和测试钱包，密钥只写进本地 `.env`）：

1. **Coinbase 沙盒充值**
   - 在 CDP Portal 的 **Live** 模式下创建只有 View 权限的 Secret API key；沙盒模式的 key 不能用于 Checkouts。
   - 设 `CDP_API_KEY_*`、沙盒 `COINBASE_CHECKOUTS_URL` 和任意 `CRON_SECRET`。
   - 用 [Base Sepolia 测试 USDC](https://portal.cdp.coinbase.com/products/faucet) 充 $5。本地是 http，付完不会自动跳回。
   - 2 分钟后请求 `GET /api/cron/payments`（带 `Authorization: Bearer $CRON_SECRET`），余额应增加一次；再请求一次，余额不变。
   - 另建一单不付款，1 小时后对账应变为 `EXPIRED`。
   - 退款：管理员调用 `POST /api/billing/refund`，正文 `{"intentId":"…","maxUsd":2}`（沙盒单次最多 $2）。
   - webhook 需要公网 HTTPS 地址，在预发布环境测。
2. **x402 测试网付款**：不需要 CDP 账号，买家也不需要 ETH。
   - 设 `X402_ENABLED=true`、`X402_PAY_TO`；用 `next start` 运行时还要设 `X402_NETWORK=eip155:84532`。
   - 准备一个单价 $0.02–$1.00 的 `PER_CALL` agent，用 `/docs` 里的示例付款。
   - 应返回 200 和带交易哈希的 `PAYMENT-RESPONSE`，`X402Payment.status` 为 `SETTLED`；同一签名再发一次应返回 409。
3. **PayPal 沙盒**：各走一次普通付款和电子支票。后者应先显示「仍在处理」，到账后由对账入账。

**已知限制**

- x402 按「一笔付款买一次调用」结算：买家中途断线，agent 已经答完的调用仍会扣款，用同一笔付款重发得到 409。
- 同一地址最多有 5 个进行中或一小时内未付成的 x402 调用，超出返回 429，付款没有用掉，可以重发。
- 退款只有管理员接口，没有后台按钮；`intentId` 要到 `PaymentIntent` 表里查。
- 中文页面不显示加密支付，但页面源码的翻译数据里仍有这些文字。
- `paymentMode` 为 `UPSTREAM_X402` 的 agent 不由我们收费，设了单价也不生效，要收费须同时改回默认模式。
- MCP 付费调用会再请求一次自己的网关。按 IP 地址表判断时，真正的调用方地址会签名后带过去；改用 `TAKO_COUNTRY_HEADER` 时，负载均衡给这个内部请求标什么国家还没有验证，标成未知则 MCP 上不会提供 x402。

---

## 9. 待决策清单

| # | 问题 | 建议 | 影响 |
|---|---|---|---|
| **C1** | 收款主体在哪个国家，是公司还是个人？ | 用美国或新加坡公司；主体在大陆则先不做 | **决定其余一切**，包括服务商和能否上线 |
| C2 ✅ | 是否推翻「x402 仅观察」（[00 §9](agent-marketplace/00-vision-and-positioning.md)、[03 §13](agent-marketplace/03-technical-architecture.md)）？ | 是。协议已到 v2，HTTP、MCP、A2A 都有规范 | 不同意则只做 9A 与 9B |
| C3 | 首批付费 agent 从哪来？ | 先自营 1–2 个，单价 ≥ $0.02 | 没有付费 agent，后面各阶段都没有收入 |
| C4 | 充值服务商？ | Coinbase Business Checkouts | 见 §4.1 的改选条件 |
| C5 | 加密充值能否退款？ | 24 小时内未使用部分可退，手续费不退 | 比 OpenRouter 宽松，客服成本略高 |
| C6 | x402 调用的平台费怎么收？ | 从发布者分成里扣 5%，与充值费率一致；不向调用方加价 | 决定 9E 的分成公式 |
| C7 | 发布者结算用代收还是直付？ | 代收（方案 A），等律师结论 | 决定 9E 能否启动 |

拍板 C1–C3 后即可开始 9A。9A 不涉及加密货币，**即使最终决定不做加密支付也值得做**。
