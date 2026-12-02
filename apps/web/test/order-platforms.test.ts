import { describe, expect, it } from 'vitest';
import { parseOrder } from '../src/order-capture/parser.js';
import { suggestedCaptureFields } from '../src/order-capture/attachment-review.js';
import { detectPrivacyRegions } from '../src/order-capture/privacy.js';
import type { OcrLine, ParsedOrder } from '../src/order-capture/types.js';

const line = (text: string, y: number, x = 20, width = 700): OcrLine => ({ id: `${y}:${x}`, text, score: .98, poly: [[x, y], [x + width, y], [x + width, y + 30], [x, y + 30]] });
const rows = (...text: string[]) => text.map((text, index) => line(text, index * 100));

describe('platform rule registry', () => {
  it('never extracts a year or a date fragment as a neighboring payment amount', () => {
    for (const date of ['2026-11-25', '2026/11/25 12:00', '付款时间：2026-11-25 12:34:56']) {
      const result = parseOrder([line('实付款', 100, 20, 110), line(date, 142, 20, 700)]);
      expect(result.fields.amount.state).toBe('missing');
    }
  });
  it('handles Linux OCR merging currency and date/time boundaries while rejecting arbitrary suffixes', () => {
    const result = parseOrder(rows('实付款：29.90CNY', '付款时间：2026-11-2512:34:56'));
    expect(result.fields.amount.value).toBe('29.9'); expect(result.fields.paymentTime.value).toBe('12:34:56');
    expect(result.fields.paymentDate.value).toBe('2026-11-25');
    expect(parseOrder(rows('实付款：29.90ABC')).fields.amount.state).toBe('missing');
  });
  const cases: [string, ParsedOrder['platform'], string][] = [
    ['京东', 'jd', '实际支付'], ['淘宝', 'taobao', '买家实付'], ['天猫', 'taobao', '买家实付'],
    ['拼多多', 'pinduoduo', '实付共计'], ['抖音', 'douyin', '支付合计'], ['快手小店', 'kuaishou', '实际支付'],
    ['闲鱼', 'xianyu', '我实付款'], ['美团外卖', 'meituan', '实付合计'], ['饿了么', 'eleme', '在线支付金额'],
    ['唯品会', 'vip', '订单实付'], ['苏宁易购', 'suning', '已支付金额'], ['1688', '1688', '买家实付'],
    ['小红书', 'xiaohongshu', '实付合计'],
  ];
  it.each(cases)('%s adds explicit aliases and retains generic fields', (brand, platform, label) => {
    const result = parseOrder(rows(`${brand}订单详情`, '支付成功', `${label}：￥1,234.50`, '付款时间：2026-11-25 12:34:56', '订单编号：00001234567890', '商品金额：1500.00', '优惠金额：265.50'));
    expect(result.platform).toBe(platform); expect(result.documentKind).toBe('order');
    expect(result.fields.amount.value).toBe('1234.5'); expect(result.fields.paymentDate.value).toBe('2026-11-25');
    expect(result.fields.orderNumber.value).toBe('00001234567890'); expect(result.ruleIds.length).toBeGreaterThan(0);
  });
  it.each(['微信支付', '支付宝'])('%s handles signed expense without confusing payment IDs and merchant orders', (brand) => {
    const result = parseOrder(rows(`${brand}账单详情`, '支付成功', '-39.90', '交易单号：42000009999999999999', '商户订单号：00001234567890', '支付时间：2026-11-25 12:00'));
    expect(result.documentKind).toBe('payment'); expect(result.fields.amount.value).toBe('39.9');
    expect(result.fields.orderNumber.value).toBe('00001234567890');
    expect(result.fields.orderNumber.candidates).toHaveLength(1);
  });
  it.each(['收入', '转账', '充值', '提现'])('does not infer a purchase amount from a %s payment bill', (kind) => {
    const result = parseOrder(rows('支付宝账单详情', '交易成功', kind, '-39.90'));
    expect(result.fields.amount.state).toBe('missing'); expect(result.warnings.join('')).toContain('业务类型');
  });
  it.each([
    ['wechat', '交易单号：42000009999999999999', '商户单号：00001234567890'],
    ['alipay', '交易号：20261125000000000001', '商家订单号：00001234567890'],
  ])('identifies %s bill structure without requiring a brand logo OCR result', (platform, paymentId, merchantId) => {
    const result = parseOrder(rows('账单详情', '支付成功', '-39.90', paymentId, merchantId));
    expect(result.platform).toBe(platform); expect(result.fields.amount.value).toBe('39.9');
    expect(result.fields.orderNumber.value).toBe('00001234567890');
  });
  it('keeps conflicting platform evidence ambiguous and isolates each parse', () => {
    expect(parseOrder(rows('京东订单详情', '实际支付：39.9', '实付款：49.9')).fields.amount.state).toBe('ambiguous');
    expect(parseOrder(rows('未知平台订单', '实际支付：39.9')).fields.amount.state).toBe('missing');
    expect(parseOrder(rows('京东订单详情', '应付总额：39.9', '待付款')).fields.amount.state).toBe('missing');
  });
  it('reads spaced Chinese labels and splits merged discount fields', () => {
    const result = parseOrder(rows('实 付 金 额：49.90 优惠金额：10.00 运费：3.00', '付 款 时 间：2026-11-25 12:30'));
    expect(result.fields.amount.value).toBe('49.9'); expect(result.fields.paymentTime.value).toBe('12:30');
  });
  it('accepts shipping annotations and OCR spacing without taking shipping charges as another paid amount', () => {
    const result = parseOrder(rows('淘宝订单详情', '实付款（含运费）49.90 优惠10.00 运费3.00', '付款时间：2026 - 11 - 25 12 : 34 : 56'));
    expect(result.fields.amount.value).toBe('49.9'); expect(result.fields.amount.candidates).toHaveLength(1);
    expect(result.fields.paymentDate.value).toBe('2026-11-25'); expect(result.fields.paymentTime.value).toBe('12:34:56');
  });

  it('parses brandless Taobao/JD/PDD/Meituan order layouts with split decimals, store headers, and wide columns', () => {
    // 1440px wide Taobao order screenshot with no "淘宝" logo, store header, and split ¥ + 125 + .50
    const taobao = parseOrder([
      line('已签收', 40, 40, 120),
      line('山姆会员商店官方旗舰店 >', 120, 40, 420),
      line('买家实付', 300, 40, 140),
      line('¥', 304, 1180, 24),
      line('125', 296, 1206, 70),
      line('.50', 304, 1278, 48),
      line('成交时间', 380, 40, 140),
      line('2026-12-01 18:22:10', 380, 1080, 300),
      line('订单编号', 440, 40, 140),
      line('294817263544001122', 440, 1050, 330),
    ]);
    expect(taobao.platform).toBe('taobao');
    expect(taobao.paymentState).toBe('paid');
    expect(taobao.fields.amount.value).toBe('125.5');
    expect(taobao.fields.amount.candidates[0]?.lineIds).toHaveLength(4);
    expect(taobao.fields.merchant.value).toBe('山姆会员商店官方旗舰店');
    expect(taobao.fields.paymentDate.value).toBe('2026-12-01');
    expect(taobao.fields.paymentTime.value).toBe('18:22:10');
    expect(taobao.fields.orderNumber.value).toBe('294817263544001122');

    // Brandless Pinduoduo screenshot with 拼单成功 + 成团时间 + wide column
    const pdd = parseOrder([
      line('拼单成功', 40, 40, 140),
      line('百亿补贴专营店 >', 120, 40, 320),
      line('实付', 260, 40, 90),
      line('¥89.90', 260, 1180, 140),
      line('成团时间', 340, 40, 140),
      line('2026-12-02 09:15:00', 340, 1060, 300),
      line('订单编号', 400, 40, 140),
      line('261202-998877665544', 400, 1040, 320),
    ]);
    expect(pdd.platform).toBe('pinduoduo');
    expect(pdd.paymentState).toBe('paid');
    expect(pdd.fields.amount.value).toBe('89.9');
    expect(pdd.fields.merchant.value).toBe('百亿补贴专营店');
    expect(pdd.fields.paymentDate.value).toBe('2026-12-02');
    expect(pdd.fields.paymentTime.value).toBe('09:15:00');
  });

  it('parses WeChat and Alipay bills with comma-grouped amounts, top merchant headers, 商品说明, and 创建时间', () => {
    const wechat = parseOrder([
      line('账单详情', 30, 460, 160),
      line('星巴克咖啡', 120, 420, 240),
      line('-1,253.11', 200, 380, 320),
      line('当前状态', 320, 40, 140),
      line('支付成功', 320, 880, 140),
      line('商品', 390, 40, 100),
      line('拿铁与早餐套餐', 390, 740, 280),
      line('支付时间', 460, 40, 140),
      line('2026-12-02 08:30:12', 460, 720, 300),
      line('支付方式', 530, 40, 140),
      line('零钱通', 530, 880, 140),
      line('交易单号', 600, 40, 140),
      line('420000234567890123456789', 600, 560, 460),
      line('商户单号', 670, 40, 140),
      line('MCH202612020001', 670, 720, 300),
    ]);
    expect(wechat.platform).toBe('wechat');
    expect(wechat.documentKind).toBe('payment');
    expect(wechat.paymentState).toBe('paid');
    expect(wechat.fields.amount.value).toBe('1253.11');
    expect(wechat.fields.merchant.value).toBe('星巴克咖啡');
    expect(wechat.fields.product.value).toBe('拿铁与早餐套餐');
    expect(wechat.fields.paymentDate.value).toBe('2026-12-02');
    expect(wechat.fields.paymentTime.value).toBe('08:30:12');
    expect(wechat.fields.orderNumber.value).toBe('MCH202612020001');

    const alipay = parseOrder([
      line('账单详情', 30, 460, 160),
      line('盒马鲜生', 120, 440, 200),
      line('-1,028.50', 200, 390, 300),
      line('交易成功', 260, 450, 160),
      line('付款方式', 360, 40, 140),
      line('花呗', 360, 920, 100),
      line('商品说明', 430, 40, 140),
      line('鲜果蔬菜配送订单', 430, 700, 320),
      line('创建时间', 500, 40, 140),
      line('2026-12-02 19:05:44', 500, 720, 300),
      line('商家订单号', 570, 40, 160),
      line('HM202612029988', 570, 720, 300),
    ]);
    expect(alipay.platform).toBe('alipay');
    expect(alipay.documentKind).toBe('payment');
    expect(alipay.paymentState).toBe('paid');
    expect(alipay.fields.amount.value).toBe('1028.5');
    expect(alipay.fields.merchant.value).toBe('盒马鲜生');
    expect(alipay.fields.product.value).toBe('鲜果蔬菜配送订单');
    expect(alipay.fields.paymentDate.value).toBe('2026-12-02');
    expect(alipay.fields.paymentTime.value).toBe('19:05:44');
    expect(alipay.fields.orderNumber.value).toBe('HM202612029988');
  });

  it('parses real Taobao/Tmall expanded & collapsed orders without tripping on 闲鱼转卖, 实付价, or 成交时间', () => {
    const tmallExpanded = parseOrder([
      line('交易成功', 40, 420, 200),
      line('天猫 移远旗舰店 >', 120, 40, 320),
      line('移远5G高增益胶棒外置天线S...', 180, 280, 520),
      line('¥10.9', 180, 920, 100),
      line('x4', 220, 950, 60),
      line('实付价 ¥10.65', 290, 280, 220),
      line('闲鱼转卖', 340, 280, 160),
      line('加入购物车', 340, 480, 180),
      line('申请售后', 340, 700, 160),
      line('共减¥1', 410, 80, 120),
      line('实付款¥52.6', 410, 740, 280),
      line('订单信息', 520, 40, 140),
      line('共10项 ^', 520, 190, 130),
      line('3317037421051021885', 520, 520, 380),
      line('复制', 520, 920, 80),
      line('支付方式', 590, 40, 140),
      line('支付宝支付', 590, 800, 200),
      line('支付宝交易号', 760, 40, 200),
      line('2026112723001167921409318610', 760, 440, 560),
      line('创建时间', 860, 40, 140),
      line('2026-11-27 21:14:34', 860, 680, 320),
      line('付款时间', 920, 40, 140),
      line('2026-11-27 21:14:39', 920, 680, 320),
      line('发货时间', 980, 40, 140),
      line('2026-11-30 09:15:57', 980, 680, 320),
      line('成交时间', 1040, 40, 140),
      line('2026-12-02 16:32:19', 1040, 680, 320),
    ]);
    expect(tmallExpanded.platform).toBe('taobao');
    expect(tmallExpanded.paymentState).toBe('paid');
    expect(tmallExpanded.fields.amount.value).toBe('52.6');
    expect(tmallExpanded.fields.merchant.value).toBe('移远旗舰店');
    expect(tmallExpanded.fields.product.value).toBe('移远5G高增益胶棒外置天线S...');
    expect(tmallExpanded.fields.orderNumber.value).toBe('3317037421051021885');
    expect(tmallExpanded.fields.paymentDate.value).toBe('2026-11-27');
    expect(tmallExpanded.fields.paymentTime.value).toBe('21:14:39');
  });

  it('parses Taobao Flash Delivery / Eleme orders with 蜂鸟准时达, 淘金币限时领取, and 下单时间', () => {
    const flash = parseOrder([
      line('订单已送到指定位置', 40, 100, 360),
      line('淘金币限时领取', 110, 40, 240),
      line('闪购 三只熊披萨(寮步店) >', 240, 40, 440),
      line('蜂鸟准时达', 240, 820, 180),
      line('98%新客必点#8英寸奥尔良烤鸡腿肉披萨-默认', 300, 220, 520),
      line('实付 ¥14.6', 300, 820, 180),
      line('价格明细 ^', 400, 40, 160),
      line('实付 ¥14.6', 400, 820, 180),
      line('配送骑士', 580, 40, 140),
      line('订单号', 640, 40, 120),
      line('8042130403964448020', 640, 500, 380),
      line('复制', 640, 900, 80),
      line('送达时间', 700, 40, 140),
      line('尽快送达', 700, 840, 140),
      line('下单时间', 760, 40, 140),
      line('2026-12-02 12:11:03', 760, 680, 320),
      line('支付方式', 820, 40, 140),
      line('支付宝', 820, 880, 100),
    ]);
    expect(flash.platform).toBe('eleme');
    expect(flash.paymentState).toBe('paid');
    expect(flash.fields.amount.value).toBe('14.6');
    expect(flash.fields.merchant.value).toBe('三只熊披萨(寮步店)');
    expect(flash.fields.product.value).toBe('98%新客必点#8英寸奥尔良烤鸡腿肉披萨-默认');
    expect(flash.fields.orderNumber.value).toBe('8042130403964448020');
    expect(flash.fields.paymentDate.value).toBe('2026-12-02');
    expect(flash.fields.paymentTime.value).toBe('12:11:03');
  });

  it('parses real JD self-operated and JD delivery orders without picking 共减 discounts or shop rating badges', () => {
    const jdSelf = parseOrder([
      line('完成', 40, 440, 120),
      line('自营 得力汽车用品京东自营旗舰店', 120, 40, 620),
      line('进店 >', 128, 860, 140),
      line('回头客超1万', 175, 40, 180),
      line('近90天5千好评', 175, 240, 220),
      line('得力（deli）充气泵汽...', 240, 290, 420),
      line('到手¥91', 240, 780, 180),
      line('实付款', 410, 40, 120),
      line('共减¥29', 410, 600, 150),
      line('合计 ¥91 >', 410, 770, 210),
      line('订单编号', 470, 40, 140),
      line('3544491014801820', 470, 520, 340),
      line('复制', 470, 880, 80),
      line('支付方式', 590, 40, 140),
      line('白条 >', 590, 840, 120),
      line('支付时间', 650, 40, 140),
      line('2026-06-29 20:36:01', 650, 620, 340),
      line('下单时间', 710, 40, 140),
      line('2026-06-29 20:35:52', 710, 620, 340),
      line('配送方式', 770, 40, 140),
      line('京东快递', 770, 820, 160),
    ]);
    expect(jdSelf.platform).toBe('jd');
    expect(jdSelf.paymentState).toBe('paid');
    expect(jdSelf.fields.amount.value).toBe('91');
    expect(jdSelf.fields.merchant.value).toBe('得力汽车用品京东自营旗舰店');
    expect(jdSelf.fields.product.value).toBe('得力(deli)充气泵汽...');
    expect(jdSelf.fields.orderNumber.value).toBe('3544491014801820');
    expect(jdSelf.fields.paymentDate.value).toBe('2026-06-29');
    expect(jdSelf.fields.paymentTime.value).toBe('20:36:01');

    const jdDelivery = parseOrder([
      line('订单已完成', 40, 100, 240),
      line('外卖 农耕记·湘菜小炒·盖码饭（寮步...', 120, 40, 680),
      line('进店 >', 130, 860, 140),
      line('周边湘菜第3名', 175, 40, 200),
      line('30日回头客363人', 175, 260, 240),
      line('【甄选】青椒火腿炒蛋...', 240, 290, 420),
      line('商品总价', 360, 40, 140),
      line('¥16.3', 360, 860, 120),
      line('全职骑手送', 480, 40, 180),
      line('支付有礼', 560, 40, 140),
      line('- ¥0.02', 560, 800, 160),
      line('合计', 620, 40, 100),
      line('共减¥3.02', 620, 660, 160),
      line('¥16.28', 620, 840, 140),
      line('安心保障', 780, 40, 160),
    ]);
    expect(jdDelivery.platform).toBe('jd');
    expect(jdDelivery.paymentState).toBe('paid');
    expect(jdDelivery.fields.amount.value).toBe('16.28');
    expect(jdDelivery.fields.merchant.value).toBe('农耕记·湘菜小炒·盖码饭(寮步...');
    expect(jdDelivery.fields.product.value).toBe('【甄选】青椒火腿炒蛋...');
  });

  it('parses real Xianyu buyer and seller orders without triggering Alipay via 支付宝交易号', () => {
    const xianyuBuy = parseOrder([
      line('交易成功', 100, 40, 200),
      line('评价完成，感谢使用闲鱼~', 180, 100, 420),
      line('LEOBOOG A75客制化机械键盘，83键，麻...', 260, 340, 460),
      line('¥199.00', 260, 820, 140),
      line('成交价 (已到达卖家账户)', 400, 40, 380),
      line('¥199.00', 400, 780, 160),
      line('订单编号', 470, 40, 140),
      line('5127949621381097739', 470, 400, 380),
      line('复制', 470, 860, 80),
      line('交易快照', 530, 40, 140),
      line('支付宝交易号', 590, 40, 180),
      line('2026112323001129731420879225', 590, 380, 460),
      line('卖家昵称', 730, 40, 140),
      line('小别免别又别', 730, 560, 220),
      line('鱼小铺', 730, 820, 120),
      line('下单时间', 790, 40, 140),
      line('2026-11-23 00:45:40', 790, 560, 340),
      line('付款时间', 850, 40, 140),
      line('2026-11-23 00:45:48', 850, 560, 340),
      line('成交时间', 970, 40, 140),
      line('2026-11-25 12:35:59', 970, 560, 340),
    ]);
    expect(xianyuBuy.platform).toBe('xianyu');
    expect(xianyuBuy.documentKind).toBe('order');
    expect(xianyuBuy.paymentState).toBe('paid');
    expect(xianyuBuy.fields.amount.value).toBe('199');
    expect(xianyuBuy.fields.merchant.value).toBe('小别免别又别');
    expect(xianyuBuy.fields.product.value).toBe('LEOBOOG A75客制化机械键盘,83键,麻...');
    expect(xianyuBuy.fields.orderNumber.value).toBe('5127949621381097739');
    expect(xianyuBuy.fields.paymentDate.value).toBe('2026-11-23');
    expect(xianyuBuy.fields.paymentTime.value).toBe('00:45:48');

    const xianyuSell = parseOrder([
      line('交易成功', 100, 40, 200),
      line('评价完成，感谢使用闲鱼~', 180, 100, 420),
      line('出网易云到2027年3月31日', 260, 340, 440),
      line('¥20.00', 260, 820, 140),
      line('预估到手', 400, 40, 160),
      line('¥19.68', 400, 780, 160),
      line('订单编号', 470, 40, 140),
      line('3317078208170006167', 470, 400, 380),
      line('支付宝交易号', 590, 40, 180),
      line('2026092723001150051456472067', 590, 380, 460),
      line('买家昵称', 670, 40, 140),
      line('tbNick_gwodg', 670, 620, 260),
      line('付款时间', 790, 40, 140),
      line('2026-09-27 18:59:23', 790, 560, 340),
      line('联系买家', 1000, 40, 140),
    ]);
    expect(xianyuSell.platform).toBe('xianyu');
    expect(xianyuSell.documentKind).toBe('order');
    expect(xianyuSell.fields.amount.value).toBe('19.68');
    expect(xianyuSell.fields.merchant.value).toBe('tbNick_gwodg');
    expect(xianyuSell.fields.product.value).toBe('出网易云到2027年3月31日');
    expect(xianyuSell.fields.orderNumber.value).toBe('3317078208170006167');
    expect(xianyuSell.fields.paymentDate.value).toBe('2026-09-27');
    expect(xianyuSell.fields.paymentTime.value).toBe('18:59:23');
    expect(xianyuSell.warnings.join('')).toContain('闲鱼卖出订单（收入）');
  });

  it('parses real brandless Pinduoduo orders with 打包中, 多人团, 拼单时间, and 支付方式：微信支付', () => {
    const pdd = parseOrder([
      line('打包中 预计15小时内发货', 60, 260, 480),
      line('好孩子旗舰店 旗舰店 12.12 >', 120, 100, 480),
      line('多人团 享7000+件超低价商品', 180, 100, 460),
      line('百亿补贴 品牌 gb好孩子婴儿纸尿裤片透气尿不湿宝宝尿...', 250, 280, 620),
      line('补贴后共优惠¥3', 450, 40, 240),
      line('实付：¥16 (免运费)', 450, 680, 280),
      line('已购规格', 510, 40, 140),
      line('学行裤L34片', 510, 760, 180),
      line('该规格补贴价', 555, 40, 180),
      line('¥19', 555, 860, 80),
      line('合计补贴价', 645, 40, 160),
      line('¥19', 645, 860, 80),
      line('平台优惠', 690, 40, 140),
      line('-¥3', 690, 860, 80),
      line('订单号：261202-161732442480717 复制', 760, 40, 680),
      line('商品快照：发生交易争议时，可作为判断依据>', 810, 40, 680),
      line('支付方式：微信支付', 860, 40, 320),
      line('下单时间：2026-12-02 17:32:43', 910, 40, 480),
      line('拼单时间：2026-12-02 17:32:52', 960, 40, 480),
    ]);
    expect(pdd.platform).toBe('pinduoduo');
    expect(pdd.documentKind).toBe('order');
    expect(pdd.paymentState).toBe('paid');
    expect(pdd.fields.amount.value).toBe('16');
    expect(pdd.fields.merchant.value).toBe('好孩子旗舰店');
    expect(pdd.fields.product.value).toBe('gb好孩子婴儿纸尿裤片透气尿不湿宝宝尿...');
    expect(pdd.fields.orderNumber.value).toBe('261202-161732442480717');
    expect(pdd.fields.paymentDate.value).toBe('2026-12-02');
    expect(pdd.fields.paymentTime.value).toBe('17:32:52');
  });

  it('parses real Meituan delivery and flash-shop orders with 合计/总计, 已优惠, and en-dash dates', () => {
    const meituanFood = parseOrder([
      line('本单9分钟送达', 80, 40, 380),
      line('放心吃：食品安全问题保障中', 160, 80, 420),
      line('致电骑手', 220, 320, 140),
      line('再来一单', 220, 740, 140),
      line('田叔豆浆·肠粉·汤粉·粥点·油炸小吃(萝岗店) >', 540, 40, 680),
      line('现磨豆浆+脆皮虾仁红米肠(3条)+鸡...', 600, 220, 560),
      line('¥25.88', 600, 820, 120),
      line('打包费', 700, 40, 120),
      line('¥3', 700, 880, 60),
      line('用户配送费', 760, 40, 180),
      line('合计', 920, 40, 100),
      line('已优惠17元', 920, 600, 160),
      line('¥14.88', 920, 790, 160),
    ]);
    expect(meituanFood.platform).toBe('meituan');
    expect(meituanFood.paymentState).toBe('paid');
    expect(meituanFood.fields.amount.value).toBe('14.88');
    expect(meituanFood.fields.merchant.value).toBe('田叔豆浆·肠粉·汤粉·粥点·油炸小吃(萝岗店)');
    expect(meituanFood.fields.product.value).toBe('现磨豆浆+脆皮虾仁红米肠(3条)+鸡...');

    const meituanFlash = parseOrder([
      line('商品已送达 >', 100, 40, 280),
      line('骑手已将包裹送至家门口', 155, 40, 360),
      line('基础配送费', 220, 40, 160),
      line('支付优惠', 280, 40, 140),
      line('-¥0.14', 280, 820, 120),
      line('总计', 340, 40, 100),
      line('已优惠¥1', 340, 600, 130),
      line('¥44.63', 340, 760, 180),
      line('慢必赔', 460, 80, 120),
      line('订单编号', 740, 40, 140),
      line('1699001617950997', 740, 220, 340),
      line('复制', 740, 840, 80),
      line('下单时间', 790, 40, 140),
      line('2026–11–30 18:40', 790, 220, 300),
      line('支付方式', 840, 40, 140),
      line('线上支付', 840, 220, 160),
    ]);
    expect(meituanFlash.platform).toBe('meituan');
    expect(meituanFlash.paymentState).toBe('paid');
    expect(meituanFlash.fields.amount.value).toBe('44.63');
    expect(meituanFlash.fields.orderNumber.value).toBe('1699001617950997');
    expect(meituanFlash.fields.paymentDate.value).toBe('2026-11-30');
    expect(meituanFlash.fields.paymentTime.value).toBe('18:40');
  });
});

describe('Chinese invoice evidence', () => {
  it.each(['增值税电子普通发票', '增值税专用发票', '电子发票（普通发票）', '电子发票（增值税专用发票）', '数电发票', '电子发票'])('parses %s without inventing a payment date', (header) => {
    const result = parseOrder(rows(header, '发票号码：00001234567890123456', '开票日期：2026年11月25日', '金额合计：100.00', '税额：13.00', '价税合计（小写）：￥113.00', '销售方名称：合成示例商店'));
    expect(result.documentKind).toBe('invoice'); expect(result.paymentState).toBe('unknown');
    expect(result.fields.amount.value).toBe('113'); expect(result.fields.invoiceDate.value).toBe('2026-11-25');
    expect(result.fields.invoiceNumber.value).toBe('00001234567890123456'); expect(result.fields.invoiceCode.state).toBe('missing');
    expect(result.fields.paymentDate.state).toBe('missing'); expect(result.fields.paymentTime.state).toBe('missing');
    expect(result.fields.merchant.value).toBe('合成示例商店');
    const selection = suggestedCaptureFields(result, {}, new Set());
    expect(selection).toMatchObject({ amount: '113', invoiceNumber: '00001234567890123456', invoiceDate: '2026-11-25' });
    expect(selection).not.toHaveProperty('date'); expect(selection).not.toHaveProperty('orderNumber');
    expect(result.warnings.join('')).toContain('不等于已付款');
  });
  it('uses the small-written total on a separate box, not net amount or tax', () => {
    const result = parseOrder([
      line('增值税电子普通发票', 0), line('金额合计：100.00', 100), line('税额：13.00', 200),
      line('价税合计（大写）：壹佰壹拾叁圆整', 300), line('（小写）￥113.00', 300, 800, 300),
      line('发票号码：00001234', 400), line('发票代码：012345678901', 500),
    ]);
    expect(result.fields.amount.value).toBe('113'); expect(result.fields.amount.candidates[0]?.lineIds).toHaveLength(2);
    expect(result.fields.invoiceNumber.value).toBe('00001234'); expect(result.fields.invoiceCode.value).toBe('012345678901');
  });
  it('uses seller name rather than buyer name in a labeled information section', () => {
    const result = parseOrder([line('电子发票（普通发票）', 0), line('开票日期：2026-11-25', 100), line('购买方信息', 200, 20, 150), line('名称：个人测试买家', 240, 20, 350), line('销售方信息', 200, 600, 150), line('名称：示例销售公司', 240, 600, 350), line('价税合计：113.00', 400)]);
    expect(result.fields.merchant.value).toBe('示例销售公司');
  });
  it.each(['红字发票', '发票作废', '已作废'])('flags %s instead of treating it as a normal purchase', (state) => {
    const result = parseOrder(rows('增值税电子普通发票', state, '价税合计：113.00', '开票日期：2026-11-25'));
    expect(['refunded', 'closed', 'ambiguous']).toContain(result.paymentState);
  });
  it('never turns a negative invoice total or two invoices into one definite payment', () => {
    expect(parseOrder(rows('电子发票（普通发票）', '价税合计：-113.00')).fields.amount.state).toBe('missing');
    const result = parseOrder(rows('增值税电子普通发票', '价税合计：113.00', '价税合计：226.00', '发票号码：00001234', '发票号码：00005678'));
    expect(result.fields.amount.state).toBe('ambiguous'); expect(result.fields.invoiceNumber.state).toBe('ambiguous');
  });
  it('does not mistake an order invoice menu for an invoice or store taxpayer IDs as invoice numbers', () => {
    const order = parseOrder(rows('京东订单详情', '发票信息', '实付款：113.00', '订单号：00001234567890'));
    expect(order.documentKind).toBe('order'); expect(order.fields.invoiceNumber.state).toBe('missing');
    const invoice = parseOrder(rows('电子发票（普通发票）', '纳税人识别号：91310000TEST000001', '开票日期：2026-11-25', '发票号码：123456789012345678901'));
    expect(invoice.fields.invoiceNumber.state).toBe('missing');
  });
  it('suggests masking buyer, taxpayer, bank and invoice identifiers including separated values', () => {
    const fields = ['购买方名称：测试买家', '纳税人识别号', '91310000TEST000001', '开户银行及账号：示例银行 000012345678', '发票号码', '00001234567890123456', '校验码：12345'].map((text, index) => line(text, index * 42));
    const regions = detectPrivacyRegions({ lines: fields, width: 1200, height: 900 });
    for (const source of fields) expect(regions.some((region) => region.y <= source.poly[0]![1] && region.y + region.height >= source.poly[2]![1])).toBe(true);
  });
});
