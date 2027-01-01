// Text of /terms, /privacy and /refunds.
//
// Everything stated here must be true of the code: when what is stored, charged or
// refunded changes, change this too. The wording has not been reviewed by a lawyer.

export type Operator = {
  /** Legal name of the company or person who runs the site and receives the payments. */
  name: string;
  /** Where it is established; its law governs the terms. */
  country: string;
  /** Address people can write to about their account, data or a refund. */
  contactEmail: string;
};

/**
 * Who runs TakoAPI. A constant rather than an environment variable, because these pages
 * are rendered when the image is built and would never see one set on the service.
 *
 * While it is null the pages say so, are not indexed, and nothing links to them. It has
 * to be filled in before real payments are taken.
 */
export const OPERATOR: Operator | null = null;

export const LEGAL_UPDATED = "2026-12-31";

export type LegalDoc = "terms" | "privacy" | "refunds";
export type LegalSection = { heading: string; body: string[] };
type Texts = Record<LegalDoc, LegalSection[]>;

function english(op: Operator | null): Texts {
  const contact = op ? op.contactEmail : "the contact address that will be published here";
  return {
    terms: [
      {
        heading: "Who you are dealing with",
        body: [
          op
            ? `TakoAPI is operated by ${op.name}, established in ${op.country}. You can reach us at ${op.contactEmail}.`
            : "The operator's name, country and contact address will be published here before paid services are offered.",
        ],
      },
      {
        heading: "What TakoAPI does",
        body: [
          "TakoAPI lists agents, projects and skills. Its gateway relays requests and replies for hosted agents and for text models enabled for your account.",
          "Most agents are run by other people. When you call one, your message goes to that agent's own server. We do not control what it does with it or how good the answer is. Do not send anything you would not want its publisher to see.",
        ],
      },
      {
        heading: "Your account and keys",
        body: [
          "You are responsible for what is done with your account and API keys. Keep keys secret, and revoke a key in the dashboard as soon as you think someone else has it.",
        ],
      },
      {
        heading: "Prepaid credit",
        body: [
          "Credit is counted in US dollars and can only be used to pay for calls made through TakoAPI. It is not a bank deposit or a digital asset. It earns no interest, cannot be transferred to another user, and cannot be withdrawn as cash. Our refund policy describes when a purchase can be reversed.",
          "A top-up may carry a fee, which is shown before you pay and taken out of the credit you receive. We refuse top-ups that would take a balance above $2,000.",
        ],
      },
      {
        heading: "What a call costs",
        body: [
          "The price of an agent is shown in the directory. The price of a call is set aside from your credit while the call is running, and charged only if it succeeds.",
          "You are not charged when the agent cannot be reached, returns an error or times out, when a stream does not finish, or when the task ends as failed, rejected or cancelled, or stops to ask you for input or authorisation. A task the agent has accepted and is still working on is charged.",
          "For a text model we reserve the maximum cost allowed by the context window, output limit and current input and output prices. We charge only for a completed response with verified token counts. Unused credit is released. A failed or incomplete response incurs no model charge. If usage cannot be verified, the reservation is released after review.",
        ],
      },
      {
        heading: "Paying with cryptocurrency",
        body: [
          "Where we offer it, you can pay in the stablecoins shown at checkout. Payments are processed by Coinbase, whose own terms and checks also apply. It is not available everywhere, and we decide this by location.",
          "Transfers on a blockchain cannot be reversed. Send the exact amount, in the token and on the network shown; anything else may be lost.",
          "When you pay for a single call directly from a wallet, the payment is settled only after the agent has answered successfully.",
        ],
      },
      {
        heading: "What is not allowed",
        body: [
          "Do not use TakoAPI to break the law, to attack or overload any system, to get around limits or charges, or to pay with money or tokens that are not yours. We may suspend an account or remove a listing that does this.",
        ],
      },
      {
        heading: "Publishing an agent",
        body: [
          "If you list an agent, you confirm that you may offer it and that its description and price are accurate. We review listings and may decline or remove them. A listing does not by itself entitle you to payment: we pay publishers only under a separate written agreement.",
        ],
      },
      {
        heading: "Availability and liability",
        body: [
          "The service is provided as it is, and we do not promise that it will always be available or free of errors. As far as the law allows, we are not liable for what an agent run by someone else does, nor for indirect losses, and our total liability to you is limited to what you paid us in the twelve months before the claim. Nothing here limits rights the law does not allow us to limit.",
        ],
      },
      {
        heading: "Changes and governing law",
        body: [
          "We may change these terms and will update the date on this page. For a change that affects credit you have already bought, the terms in force when you bought it continue to apply to that credit.",
          op
            ? `These terms are governed by the law of ${op.country}, together with any consumer protection law of the place where you live that cannot be set aside by contract.`
            : "The governing law will be stated here together with the operator's details.",
        ],
      },
    ],
    privacy: [
      {
        heading: "What we store",
        body: [
          "Account: your name, email address and profile picture, the profile details you add, and, if you use a password, a hash of it. If you sign in with Google or Apple, the identifiers and tokens they give us.",
          "Activity: the agents and skills you publish, like, bookmark, rate or review, and whether you subscribed to our emails.",
          "Usage records include the selected agent or model, request and key identifiers, time, duration, outcome, and charges. Model records also include the price version, reservation, route, token counts when available, and settlement. The gateway does not save message or reply text in these records.",
          "Payments: amounts, times, the payment provider's reference and, for cryptocurrency, the paying wallet address, the network and the transaction. We never receive your card or bank details.",
          "Technical logs: page and API requests with the browser's identification and a scrambled form of your IP address that changes every day. Your plain IP address is kept only briefly, to limit how many requests one address can make. Our hosting provider also keeps its own request logs.",
          "Cookies: one that keeps you signed in, and one that remembers your language. Google Analytics sets its own only if you accept it.",
          "Public sources: for listed projects and skills, and to contact their authors, information those authors have published themselves, such as a name, website or public email address.",
        ],
      },
      {
        heading: "Why we use it",
        body: [
          "To run your account, deliver calls, charge for them correctly, prevent abuse, send you the messages you asked for, and keep the records that accounting law requires. We do not sell personal data.",
        ],
      },
      {
        heading: "Who else receives it",
        body: [
          "The hosted agent or model provider receives your messages to process your request. A model route may use an intermediary such as OpenRouter. The gateway does not forward your TakoAPI key or account profile. Do not include secrets or personal details in your messages.",
          "We use Google Cloud for hosting in the United States, Resend for email, PayPal for payments and, where offered, Coinbase for cryptocurrency payments. Payments on a blockchain are public and permanent.",
          "Google Analytics is loaded only if you accept it in the banner.",
        ],
      },
      {
        heading: "How long we keep it",
        body: [
          "Our request log cleanup uses a 90-day window. Model routing cleanup removes provider request identifiers and request fingerprints older than 90 days. We retain duplicate prevention identifiers and billing links with the usage record. Account, usage and payment records are kept while your account exists and afterwards for as long as the law requires.",
        ],
      },
      {
        heading: "Your choices",
        body: [
          `You can ask for a copy of your data, or for it to be corrected or deleted, by writing to ${contact}. We cannot delete records we are legally required to keep, or anything on a blockchain. You may also complain to the data protection authority where you live.`,
        ],
      },
    ],
    refunds: [
      {
        heading: "Unused credit",
        body: [
          "You can ask for a refund of a top-up paid with cryptocurrency within 24 hours of paying. We refund the part you have not spent. The top-up fee is not refunded.",
          "Otherwise credit is not refundable, except where the law gives you that right.",
        ],
      },
      {
        heading: "Where the money goes",
        body: [
          "Refunds go only to the payment method or wallet the money came from. We cannot send them to a different account or address.",
          "A cryptocurrency payment is refunded in the token it was paid in, for the US dollar amount being refunded. It can take some time to be confirmed on the network.",
        ],
      },
      {
        heading: "Failed calls",
        body: [
          "If you believe you were charged for a failed call, write to us with its time, the agent or model name and the request ID if available. We will correct your balance or return the payment.",
        ],
      },
      {
        heading: "How to ask",
        body: [`Write to ${contact} from the email address of your account and tell us which top-up it is about.`],
      },
    ],
  };
}

function chinese(op: Operator | null): Texts {
  const contact = op ? op.contactEmail : "将在此处公布的联系地址";
  return {
    terms: [
      {
        heading: "运营者",
        body: [
          op
            ? `TakoAPI 由 ${op.name} 运营，所在地为 ${op.country}。联系方式：${op.contactEmail}。`
            : "运营者的名称、所在国家和联系方式，将在提供付费服务之前公布于此。",
        ],
      },
      {
        heading: "TakoAPI 提供什么",
        body: [
          "TakoAPI 收录智能体、项目和技能。网关负责转发你与托管智能体或账号已开通的文本模型之间的请求和回复。",
          "多数 agent 由其他人运营。调用时，你的消息会发送到该 agent 自己的服务器。我们无法控制它如何使用这些内容，也无法保证回答质量。请不要发送你不希望发布者看到的内容。",
        ],
      },
      {
        heading: "账号与密钥",
        body: ["你需要对使用你的账号和 API key 进行的操作负责。请妥善保管密钥；一旦怀疑泄露，请立即在控制台吊销。"],
      },
      {
        heading: "预付额度",
        body: [
          "额度以美元计，只能用于支付通过 TakoAPI 进行的调用。它不是存款，也不是数字资产；不计利息，不能转给其他用户，也不能提现。什么情况下可以撤销购买，见退款政策。",
          "充值可能收取手续费，付款前会显示，并从到账额度中扣除。充值后余额将超过 2,000 美元的，我们不予受理。",
        ],
      },
      {
        heading: "调用如何收费",
        body: [
          "agent 的价格显示在目录中。调用进行期间，相应金额会从额度中预留，只有调用成功才会扣除。",
          "以下情况不收费：agent 无法访问、返回错误或超时；流式响应没有完成；任务以失败、被拒绝或取消结束，或停下来等待你输入或授权。agent 已接受并仍在处理的任务会收费。",
          "调用文本模型时，我们按上下文窗口、输出上限和当前的输入输出价格预留最高费用。响应完成且用量核实后，按实际 token 数扣费，释放多余预留。失败或中断不收取模型调用费。用量无法核实时，核对结束后释放预留。",
        ],
      },
      {
        heading: "使用加密货币付款",
        body: [
          "在提供该方式的地区，你可以使用收银台显示的稳定币付款。付款由 Coinbase 处理，同时适用其条款和审核。该方式并非在所有地区提供，我们依据所在位置判断。",
          "区块链转账无法撤销。请按显示的金额、代币和网络付款，否则资金可能丢失。",
          "直接用钱包为单次调用付款时，只有在 agent 成功返回后才会结算。",
        ],
      },
      {
        heading: "禁止的行为",
        body: ["不得利用 TakoAPI 从事违法活动、攻击或压垮任何系统、规避限制或收费，或使用不属于你的资金或代币付款。对此我们可以暂停账号或下架相关内容。"],
      },
      {
        heading: "发布 agent",
        body: ["发布 agent 即表示你有权提供它，且描述与价格准确。我们会审核，并可以拒绝或下架。上架本身不代表你有权获得付款：我们只依据单独签订的书面协议向发布者付款。"],
      },
      {
        heading: "可用性与责任",
        body: ["服务按现状提供，我们不承诺始终可用或没有错误。在法律允许的范围内，我们不对他人运营的 agent 的行为负责，也不对间接损失负责；我们对你的全部责任以索赔前十二个月内你向我们支付的金额为限。法律不允许限制的权利不受本条影响。"],
      },
      {
        heading: "变更与适用法律",
        body: [
          "我们可能修改本条款，并更新本页日期。若修改影响你已购买的额度，该额度继续适用购买时的条款。",
          op
            ? `本条款适用 ${op.country} 法律，以及你居住地不得以合同排除的消费者保护法律。`
            : "适用法律将与运营者信息一并公布。",
        ],
      },
    ],
    privacy: [
      {
        heading: "我们保存什么",
        body: [
          "账号：姓名、邮箱、头像、你填写的个人资料；使用密码登录时，保存密码的哈希值；使用 Google 或 Apple 登录时，保存它们提供的标识和令牌。",
          "站内活动：你发布、点赞、收藏、评分或评论的 agent 和技能，以及是否订阅了我们的邮件。",
          "使用记录包括智能体或模型、请求和密钥的标识、时间、耗时、结果与费用。模型调用还会记录报价版本、预留金额、线路、可获取的 token 数和结算状态。网关不会在这些记录里保存消息或回复正文。",
          "付款：金额、时间、支付服务商的单号；加密货币付款还包括付款钱包地址、网络和交易。我们不会接触你的银行卡或银行账户信息。",
          "技术日志：页面和 API 请求，包含浏览器标识，以及每天更换、经过加扰的 IP 标识。原始 IP 只短暂保留，用于限制同一地址的请求次数。托管服务商另有自己的请求日志。",
          "Cookie：一个用于保持登录，一个用于记住语言。只有你同意后，Google Analytics 才会设置它自己的 Cookie。",
          "公开来源：对于收录的项目和技能，以及联系其作者时，我们使用作者自己公开的信息，例如姓名、网站或公开邮箱。",
        ],
      },
      {
        heading: "用途",
        body: ["用于维护账号、完成调用、正确计费、防止滥用、发送你要求的消息，以及保存会计法规要求的记录。我们不出售个人数据。"],
      },
      {
        heading: "谁会收到这些数据",
        body: [
          "托管智能体或模型服务商会收到你的消息以处理请求。部分模型线路会经过 OpenRouter 等中转服务。网关不会转发你的 TakoAPI 密钥或账号资料。请勿在消息中填写密钥或个人信息。",
          "我们使用位于美国的 Google Cloud 托管服务，使用 Resend 发送邮件，使用 PayPal 收款；在提供加密货币付款的地区使用 Coinbase。区块链上的付款是公开且永久的。",
          "只有你在横幅中同意后，才会加载 Google Analytics。",
        ],
      },
      {
        heading: "保存多久",
        body: ["站内请求日志按 90 天的窗口清理。模型线路清理任务会移除超过 90 天的上游请求标识和请求指纹，去重标识和账本关联随使用记录保留。账号、使用和付款记录在账号存续期间保存，之后按法律要求的期限保存。"],
      },
      {
        heading: "你的选择",
        body: [`你可以写信至 ${contact}，索取、更正或删除你的数据。法律要求保存的记录和区块链上的内容无法删除。你也可以向居住地的数据保护机构投诉。`],
      },
    ],
    refunds: [
      {
        heading: "未使用的额度",
        body: [
          "使用加密货币支付的充值，可在付款后 24 小时内申请退款。我们退还尚未使用的部分，充值手续费不退。",
          "其他情况下额度不予退款，法律另有规定的除外。",
        ],
      },
      {
        heading: "退到哪里",
        body: [
          "退款只会退回原付款方式或原付款钱包，不能退到其他账户或地址。",
          "加密货币付款以原付款代币退回，金额按应退的美元金额计算。链上确认可能需要一些时间。",
        ],
      },
      {
        heading: "失败的调用",
        body: ["如果你认为某次失败的调用被收了费，请告诉我们调用时间、智能体或模型名称，并尽量提供请求 ID。我们会更正余额或退回付款。"],
      },
      {
        heading: "如何申请",
        body: [`请用账号邮箱写信至 ${contact}，并说明是哪一笔充值。`],
      },
    ],
  };
}

/** The document in the reader's language where we have it, otherwise in English. */
export function legalText(
  doc: LegalDoc,
  locale: string,
  operator: Operator | null = OPERATOR
): { lang: "en" | "zh"; sections: LegalSection[] } {
  const lang = locale === "zh" ? "zh" : "en";
  return { lang, sections: (lang === "zh" ? chinese : english)(operator)[doc] };
}
