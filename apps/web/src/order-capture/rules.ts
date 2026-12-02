import type { OrderFieldKey, ParsedOrder } from './types.js';

export type FieldLabels = Partial<Record<OrderFieldKey, RegExp>>;
export interface OrderRule {
  id: string;
  platform: ParsedOrder['platform'];
  matches: (text: string) => boolean;
  labels?: FieldLabels;
  /** Lower-priority date/time labels used only when explicit 付款时间/支付时间 is absent. */
  fallbackDateLabels?: RegExp;
  documentKind?: ParsedOrder['documentKind'];
  signedExpense?: boolean;
}
const ORDER_CONTEXT = /订单|实付|收货|支付|交易|账单|发货|签收|配送|送达|送到|成交价|预估到手/;
const ECOMMERCE_ORDER_CUES = /收货信息|配送骑士|蜂鸟|加入购物车|申请售后|再买一单|闲鱼转卖|退货宝|价格明细|交易快照|联系卖家|联系买家|查看钱款|查看评价|卖家昵称|买家昵称|支付宝交易号|商品快照|再次拼单|联系商家|申请退款|催发货|多人团/;
const commerce = (brand: RegExp, cues?: RegExp) => (text: string) => (
  (brand.test(text) || Boolean(cues?.test(text))) && ORDER_CONTEXT.test(text)
);
export const INVOICE_HEADER = /(?:增值税(?:电子)?(?:普通|专用)?发票|电子(?:普通|专用)发票|电子发票\s*[（(](?:增值税)?(?:普通|专用)发票[）)]|(?:^|\n)电子发票(?:\n|$)|数电发票|全面数字化的电子发票)/;

/** Aliases establish meaning, never absolute screen coordinates or largest-number guesses. */
export const ORDER_RULES: readonly OrderRule[] = [
  {
    id: 'jd.order.v1',
    platform: 'jd',
    matches: commerce(/京东/, /京豆|PLUS会员|京东自营|京东快递|京东秒送|京东白条|京东支付|白条账单|全职骑手送|支付有礼|卖了换钱|买贵双倍赔|安心保障/),
    labels: {
      amount: /实际支付|已支付金额|实付款|(?:^|\s)合计(?=$|[\s:：¥￥])/,
      orderNumber: /订单编号|订单号/,
    },
  },
  {
    id: 'taobao.order.v1',
    platform: 'taobao',
    matches: (text) => (
      /淘宝|天猫/.test(text)
      || (!/1688|阿里巴巴|闲鱼(?!转卖)|蜂鸟/.test(text) && /买家实付|淘金币(?!限时领取)|88VIP|天猫超市|支付宝交易号|淘宝订单号/.test(text))
    ) && ORDER_CONTEXT.test(text),
    labels: {
      amount: /买家实付|实付\s*\(含运费\)|实付款/,
      orderNumber: /淘宝订单号|订单编号|订单信息/,
      merchant: /店铺名称|卖家昵称/,
    },
    fallbackDateLabels: /成交时间|下单时间/,
  },
  {
    id: 'pinduoduo.order.v1',
    platform: 'pinduoduo',
    matches: commerce(/拼多多|拼单已拼成/, /多多支付|拼单成功|先用后付|成团时间|拼单时间|多人团|再次拼单|商品快照|已购规格|该规格补贴价|合计补贴价|未发货可秒退|催发货/),
    labels: {
      amount: /实际支付|实付共计/,
      merchant: /店铺名称|商家名称/,
    },
    fallbackDateLabels: /拼单时间|成团时间|成交时间/,
  },
  {
    id: 'douyin.order.v1',
    platform: 'douyin',
    matches: commerce(/抖音|抖店/, /抖音支付|抖音月付|主订单编号|主订单号/),
    labels: {
      amount: /实际支付|支付合计/,
      orderNumber: /主订单编号|主订单号/,
    },
  },
  {
    id: 'kuaishou.order.v1',
    platform: 'kuaishou',
    matches: commerce(/快手|快手小店/),
    labels: { amount: /实际支付|支付合计/ },
  },
  {
    id: 'xianyu.order.v1',
    platform: 'xianyu',
    matches: commerce(/闲鱼(?!转卖)/, /我实付款|宝贝名称|闲鱼号|鱼小铺|预估到手|查看钱款/),
    labels: {
      amount: /我实付款|买家实付|实际付款|成交价|预估到手/,
      merchant: /卖家昵称|买家昵称/,
      product: /宝贝名称/,
    },
    fallbackDateLabels: /成交时间|下单时间/,
  },
  {
    id: 'meituan.order.v1',
    platform: 'meituan',
    matches: commerce(/美团|美团外卖/, /美团骑手|美团支付|神券|餐具数量|期望送达|放心吃|致电骑手|用户配送费|慢必赔|基础配送费|骑手已将包裹送至/),
    labels: {
      amount: /实际支付|实付合计|(?:^|\s)(?:合计|总计)(?=$|[\s:：¥￥])/,
      merchant: /商家名称|餐厅名称|门店名称/,
      product: /餐品名称/,
    },
    fallbackDateLabels: /下单时间/,
  },
  {
    id: 'eleme.order.v1',
    platform: 'eleme',
    matches: commerce(/饿了么|饿了麼/, /蜂鸟|超级吃货卡|餐盒费|在线支付金额/),
    labels: { amount: /实际支付|在线支付金额/, merchant: /商家名称|餐厅名称|门店名称/ },
    fallbackDateLabels: /下单时间/,
  },
  {
    id: 'vip.order.v1',
    platform: 'vip',
    matches: commerce(/唯品会/),
    labels: { amount: /实际支付|订单实付/ },
  },
  {
    id: 'suning.order.v1',
    platform: 'suning',
    matches: commerce(/苏宁易购/),
    labels: { amount: /实际支付|已支付金额/ },
  },
  {
    id: '1688.order.v1',
    platform: '1688',
    matches: commerce(/1688|阿里巴巴/),
    labels: { amount: /买家实付|实际支付/ },
  },
  {
    id: 'xiaohongshu.order.v1',
    platform: 'xiaohongshu',
    matches: commerce(/小红书/, /薯店/),
    labels: { amount: /实际支付|实付合计/ },
  },
  {
    id: 'wechat.bill.v1',
    platform: 'wechat',
    matches: (text) => !ECOMMERCE_ORDER_CUES.test(text) && (
      /微信支付|微信账单/.test(text)
      || (/账单详情|当前状态/.test(text) && /交易单号/.test(text) && /商户单号|商户全称|零钱|零钱通|财付通/.test(text))
    ) && /账单详情|交易单号|支付成功|当前状态/.test(text),
    documentKind: 'payment',
    signedExpense: true,
    labels: {
      amount: /支付总额|支出金额/,
      merchant: /收款方|商户全称/,
      product: /(?:^|\n)商品(?=$|[\s:：])|商品说明/,
      orderNumber: /商户单号|商户订单号/,
    },
  },
  {
    id: 'alipay.bill.v1',
    platform: 'alipay',
    matches: (text) => !ECOMMERCE_ORDER_CUES.test(text) && (
      /支付宝/.test(text)
      || (/账单详情/.test(text) && /(?:^|\n)交易号|商家订单号/.test(text) && /花呗|余额宝|商家订单号|付款方式|商品说明|创建时间/.test(text))
    ) && /账单详情|交易号|支付成功|付款方式/.test(text),
    documentKind: 'payment',
    signedExpense: true,
    labels: {
      amount: /支出金额|付款总额/,
      merchant: /对方名称|商家名称|收款方/,
      product: /商品说明|交易说明/,
      orderNumber: /商家订单号|商户订单号/,
    },
    fallbackDateLabels: /创建时间/,
  },
  {
    id: 'cn.invoice.v1',
    platform: 'unknown',
    matches: (text) => INVOICE_HEADER.test(text) && /价税合计|开票日期|发票号码/.test(text),
    documentKind: 'invoice',
    labels: {
      amount: /价税合计(?:\s*\([大小]写\))?/,
      invoiceNumber: /发票号码/,
      invoiceCode: /发票代码/,
      invoiceDate: /开票日期/,
      merchant: /销售方名称|销方名称/,
    },
  },
];
