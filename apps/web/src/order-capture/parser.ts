import { D, isValidDay } from '@zichan/core';
import type { FieldCandidate, OcrLine, OrderField, OrderFieldKey, ParsedOrder } from './types.js';
import { ORDER_RULES, type OrderRule, type FieldLabels } from './rules.js';
export { ORDER_RULES, type OrderRule } from './rules.js';

const LABELS: FieldLabels = {
  amount: /实付款|实付金额|实际付款|支付金额|付款金额|实付(?!积分|价)|实收金额/,
  paymentDate: /付款时间|支付时间|交易时间|付款日期|支付日期/,
  paymentTime: /付款时间|支付时间|交易时间|付款日期|支付日期/,
  orderNumber: /商(?:户|家)订单号|订单编号|订单号码|订单号/,
  trackingNumber: /物流单号|快递单号|运单号码|运单号|物流编号/,
  merchant: /店铺名称|商家名称|收款商户|收款方|商户名称/,
  product: /商品名称|商品信息|商品明细/,
};
const AMOUNT_FRAGMENT = /^(?:[¥￥$€]|[-−]|[-−]\s*[¥￥$€]?|(?:[¥￥$€]\s*)?(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,4})?|\.\d{1,4}|元|CNY|RMB|USD|EUR|JPY)$/i;
const PAYMENT_HEADER_NOISE = /^(?:账单详情|全部账单|支付成功|交易成功|付款成功|当前状态|完成|返回|常见问题|账单管理|支出|收入|查看详情|管理|详情)$/;
const STORE_HEADER_CUE = /旗舰店|专卖店|专营店|官方店|自营|超市|门店|外卖|便利店|药房|书店|小店|百货|直营店|专柜|店[)）]?$/;
const STORE_BADGE_PREFIX = /^(?:天猫|淘宝|京东|自营|闪购|美团|饿了么|拼多多|品牌|外卖)\s*/;
const PRODUCT_BADGE_PREFIX = /^(?:(?:百亿补贴|品牌|多人团|万人团|官方补贴|秒杀)\s*)+/;
const PRODUCT_BELOW_STORE_NOISE = /^(?:[¥￥$€]|[-−]?\d+(?:\.\d+)?(?:\s*元)?$|x\d+$|×\s*\d+$|共\d+件|实付|价格明细|备注|不支持|退货宝|假一赔四|闲鱼转卖|加入购物车|申请售后|蜂鸟|准时达|订单信息|收货信息|发票|配送骑士|送达时间|下单时间|支付方式|进店|回头客|近\d+天|周边.+第\d+名|\d+日回头客|无理由退货|卖了换钱|加购物车|使用说明|商品总价|多人团|立享低价|补贴后共优惠|已购规格|该规格补贴价|已购数量|合计补贴价|平台优惠|联系商家|申请退款|商品快照|拼单时间|设为匿名|再次拼单|催发货|\d+天价保|未发货可秒退|退货包运费)/i;
const AMOUNT_DISCOUNT_NOISE = /共减|已减|立减|满减|已退|退券|补贴|抵扣|优惠券|已优惠|红包/;

export function lineBox(line: OcrLine) {
  const xs = line.poly.map((point) => point[0]), ys = line.poly.map((point) => point[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
const normalized = (text: string) => text.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '').trim();
const compact = (text: string) => normalized(text).replace(/\s+/g, '');
function field(candidates: FieldCandidate[]): OrderField {
  const ranked = [...candidates].sort((a, b) => b.priority - a.priority);
  const unique: FieldCandidate[] = [];
  for (const candidate of ranked) {
    const existing = unique.find((row) => row.value === candidate.value);
    if (existing) existing.lineIds = [...new Set([...existing.lineIds, ...candidate.lineIds])];
    else unique.push({ ...candidate, lineIds: [...candidate.lineIds] });
  }
  const top = unique[0];
  if (!top) return { state: 'missing', candidates: [] };
  const competing = unique.filter((row) => row.priority === top.priority);
  return competing.length > 1 ? { state: 'ambiguous', candidates: unique }
    : { state: 'suggested', value: top.value, candidates: unique };
}
function extract(key: OrderFieldKey, text: string): string[] {
  const value = normalized(text);
  if (key === 'amount') {
    // Currency symbols are optional only after a payment label has established the meaning.
    const matches = [...value.matchAll(/(?:[¥￥$€]|CNY|RMB|USD|EUR|JPY)?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,4})?)(?:\s*元)?(?:\s*(?:CNY|RMB|USD|EUR|JPY))?/gi)];
    return matches.filter((match) => !/[\dA-Za-z\-−负]/.test(value[(match.index ?? 0) - 1] ?? '')
      && !/[\dA-Za-z:/年月日.\-]/.test(value[(match.index ?? 0) + match[0].length] ?? ''))
      .flatMap((match) => { try { const amount = D(match[1]!.replaceAll(',', '')); return amount.gt(0) ? [amount.toString()] : []; } catch { return []; } });
  }
  if (key === 'paymentDate' || key === 'invoiceDate') {
    return [...value.matchAll(/(20\d{2})\s*[-–—−/.年]\s*(\d{1,2})\s*[-–—−/.月]\s*(\d{1,2})日?/g)].map((match) => `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}`).filter(isValidDay);
  }
  if (key === 'paymentTime') return [...value.replace(/(20\d{2}[-–—−/.年]\d{1,2}[-–—−/.月]\d{2})(?=\d{1,2}\s*:)/g, '$1 ').replace(/(\d)\s*:\s*(?=\d)/g, '$1:').matchAll(/(?:^|[\s日T])([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?!\d)/g)]
    .map((match) => `${match[1]!.padStart(2, '0')}:${match[2]}${match[3] ? `:${match[3]}` : ''}`);
  if (key === 'invoiceNumber' || key === 'invoiceCode') {
    const digits = compact(value).replace(/^[:：]+/, '');
    const expected = key === 'invoiceNumber' ? /^(?:\d{8}|\d{20})$/ : /^(?:\d{10}|\d{12})$/;
    return expected.test(digits) ? [digits] : [];
  }
  if (key === 'orderNumber' || key === 'trackingNumber') return [...compact(value).matchAll(/[A-Za-z0-9][A-Za-z0-9_-]{5,79}/g)].map((match) => match[0]);
  if (key === 'merchant' || key === 'product') {
    const cleaned = value.replace(/^[\s:：-]+/, '').trim();
    // Public prose is never applied automatically. Exclude obvious recipient/contact text even in preview fields.
    return cleaned && cleaned.length <= 160 && !/收货|收件|电话|手机|地址|\d{7,}/.test(cleaned) ? [cleaned] : [];
  }
  return [];
}

/**
 * E-commerce apps frequently style currency symbols, integer digits, and
 * decimal digits in different font sizes (`¥` `125` `.50`), causing OCR to
 * split one amount into 2-3 adjacent boxes on the same row.
 */
function mergeInlineAmountFragments(anchor: OcrLine, all: readonly OcrLine[]): { text: string; lines: OcrLine[] } {
  const startText = normalized(anchor.text);
  if (!AMOUNT_FRAGMENT.test(startText)) return { text: startText, lines: [anchor] };
  const chain: OcrLine[] = [anchor];
  let combined = startText;
  let currentBox = lineBox(anchor);
  for (let step = 0; step < 3; step += 1) {
    const currentH = Math.max(1, currentBox.bottom - currentBox.y);
    const currentMidY = (currentBox.y + currentBox.bottom) / 2;
    const next = all
      .filter((other) => !chain.some((seen) => seen.id === other.id))
      .map((other) => ({ other, box: lineBox(other), text: normalized(other.text) }))
      .filter(({ box, text }) => {
        if (!AMOUNT_FRAGMENT.test(text)) return false;
        const otherH = Math.max(1, box.bottom - box.y);
        const maxH = Math.max(currentH, otherH);
        const midY = (box.y + box.bottom) / 2;
        const gap = box.x - currentBox.right;
        return Math.abs(midY - currentMidY) <= maxH * 0.9 && gap >= -maxH * 0.6 && gap <= maxH * 1.6;
      })
      .sort((left, right) => left.box.x - right.box.x)[0];
    if (!next) break;
    // Only merge valid continuations (e.g. currency -> number, number -> .decimal, number -> unit).
    const nextCombined = `${combined}${next.text}`;
    if (!/^[-−]?\s*[¥￥$€]?\s*(?:(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,4})?)?(?:元|CNY|RMB|USD|EUR|JPY)?$/i.test(nextCombined)) break;
    chain.push(next.other);
    combined = nextCombined;
    currentBox = next.box;
  }
  return { text: combined, lines: chain };
}

function appendTrailingDecimalFragment(line: OcrLine, tail: string, all: readonly OcrLine[]): { text: string; extraLines: OcrLine[] } {
  if (!/\d$/.test(tail.trim())) return { text: tail, extraLines: [] };
  const box = lineBox(line);
  const h = Math.max(1, box.bottom - box.y);
  const midY = (box.y + box.bottom) / 2;
  const decimal = all
    .filter((other) => other.id !== line.id)
    .map((other) => ({ other, box: lineBox(other), text: normalized(other.text) }))
    .filter(({ box: at, text }) => /^\.\d{1,4}(?:元|CNY|RMB|USD|EUR|JPY)?$/i.test(text)
      && Math.abs((at.y + at.bottom) / 2 - midY) <= Math.max(h, at.bottom - at.y) * 0.9
      && at.x - box.right >= -h * 0.5 && at.x - box.right <= h * 1.6)
    .sort((left, right) => left.box.x - right.box.x)[0];
  return decimal ? { text: `${tail}${decimal.text}`, extraLines: [decimal.other] } : { text: tail, extraLines: [] };
}

const NEIGHBOR_LABEL_NOISE = /^(?:当前状态|支付状态|交易状态|支付方式|付款方式|支付时间|付款时间|交易时间|创建时间|下单时间|成交时间|成团时间|拼单时间|发货时间|送达时间|交易单号|交易号|商户单号|商户订单号|商家订单号|订单编号|订单号|订单信息|订单保障|商品|商品说明|商户全称|收款方|对方名称|账单分类|备注|标签和备注|定位|账单管理|复制|展开|价格明细|收货信息|发票|配送骑士|共\d+项[v^∧∨]?|查看全部|去支付宝中查看|未添加开票信息|鱼小铺|交易快照|商品快照|支付宝交易号|收货地址|卖家昵称|买家昵称|联系卖家|联系买家|联系商家|申请退款|查看钱款|查看评价|删除订单|设为匿名|再次拼单|催发货|已购规格|该规格补贴价|已购数量|合计补贴价|平台优惠)$/;

function neighboringValues(line: OcrLine, all: OcrLine[], pageWidth: number): Array<{ line: OcrLine; sameRow: boolean }> {
  const box = lineBox(line), height = Math.max(1, box.bottom - box.y);
  const maxRightGap = Math.max(1600, pageWidth);
  return all.flatMap((other) => {
    if (other.id === line.id) return [];
    const at = lineBox(other), otherHeight = Math.max(1, at.bottom - at.y);
    const sameRow = Math.abs((at.y + at.bottom - box.y - box.bottom) / 2) <= Math.max(height, otherHeight) * 0.75
      && at.x >= box.right - height && at.x - box.right <= maxRightGap;
    const below = at.y >= box.bottom - 2 && at.y - box.bottom <= height * 2
      && Math.max(at.x, box.x) <= Math.min(at.right, box.right) + height * 2;
    return sameRow || below ? [{ line: other, sameRow }] : [];
  }).sort((a, b) => {
    if (a.sameRow !== b.sameRow) return a.sameRow ? -1 : 1;
    const left = lineBox(a.line), right = lineBox(b.line);
    return Math.abs(left.y - box.y) - Math.abs(right.y - box.y) || left.x - right.x;
  }).slice(0, 4);
}
export function parseOrder(lines: readonly OcrLine[], rules: readonly OrderRule[] = ORDER_RULES): ParsedOrder {
  const usable = lines.filter((line) => line.poly.length >= 3 && line.poly.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)) && line.text.trim());
  const pageWidth = usable.reduce((max, line) => Math.max(max, lineBox(line).right), 1000);
  const text = usable.map((line) => compact(line.text)).join('\n');
  const matched = rules.filter((rule) => rule.matches(text));
  const documentKind: ParsedOrder['documentKind'] = matched.some((rule) => rule.documentKind === 'invoice') ? 'invoice' : matched.some((rule) => rule.documentKind === 'payment') ? 'payment' : 'order';
  const candidates: Record<OrderFieldKey, FieldCandidate[]> = { amount: [], currency: [], paymentDate: [], paymentTime: [], orderNumber: [], trackingNumber: [], merchant: [], product: [], invoiceNumber: [], invoiceCode: [], invoiceDate: [] };
  const gather = (labels: FieldLabels, ruleId?: string, priorityScale = { direct: 100, sameRow: 85, below: 75 }) => {
    for (const [key, label] of Object.entries(labels) as [OrderFieldKey, RegExp][]) {
      for (const line of usable) {
        const source = normalized(line.text), match = new RegExp(label.source, label.flags.replace(/[gy]/g, '')).exec(source);
        if (!match) continue;
        // A following label starts a different field even if OCR merged an entire row.
        let rawTail = source.slice(match.index + match[0].length).replace(/^[\s:：]+/, '').replace(/^\((?:含|包含|已到达)[^)]*\)\s*/, '').split(/优惠|运费|税额|税率|数量|发票号码|发票代码|开票日期|订单编号|付款时间|支付时间|收货地址|纳税人识别号|统一社会信用代码|开户银行/)[0]!;
        if (key === 'amount') rawTail = rawTail.replace(/(?:共减|已减|立减|满减|已优惠)\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?\s*元?/g, '').replace(/[>›》]\s*$/, '').trim();
        if (key === 'orderNumber') rawTail = rawTail.replace(/^共\d+项[\s^v∧∨]*/, '').replace(/\s*复制\s*$/, '').trim();
        const directTail = key === 'amount' ? appendTrailingDecimalFragment(line, rawTail, usable) : { text: rawTail, extraLines: [] };
        const direct = extract(key, directTail.text);
        const add = (values: string[], evidence: OcrLine[], priority: number, reason: string) => {
          for (const value of values) candidates[key].push({ value, lineIds: evidence.map((row) => row.id), priority, reason, ruleId });
        };
        if (direct.length) add(direct, [line, ...directTail.extraLines], priorityScale.direct, `明确字段：${match[0]}`);
        else {
          const consumedIds = new Set<string>();
          for (const { line: near, sameRow } of neighboringValues(line, usable, pageWidth)) {
            if (consumedIds.has(near.id)) continue;
            const merged = key === 'amount' ? mergeInlineAmountFragments(near, usable) : { text: normalized(near.text), lines: [near] };
            const nearby = key === 'orderNumber'
              ? merged.text.replace(/\s*复制\s*$/, '').trim()
              : key === 'amount'
                ? merged.text.replace(/[>›》]\s*$/, '').trim()
                : merged.text;
            // A neighboring label/value belonging to shipping, discount, recipient, or order identifiers is not payment evidence.
            if (NEIGHBOR_LABEL_NOISE.test(compact(nearby))
              || (key === 'amount' && AMOUNT_DISCOUNT_NOISE.test(nearby))
              || /原价|优惠|运费|商品金额|订单号|运单|电话|收货|收件|地址|下单|创建|税额|税率|纳税|识别号|发票号码|发票代码|购买方|销售方|开票日期/.test(nearby)
              || (key === 'amount' && /(?:付款|支付|交易)(?:时间|日期)|20\d{2}\s*[-/.年]\s*\d{1,2}/.test(nearby))) continue;
            if ((key === 'amount' || key === 'paymentDate' || key === 'invoiceDate') && /(?:^|\D)\d{8,}(?:\D|$)/.test(nearby)) continue;
            const extracted = extract(key, nearby);
            if (extracted.length) {
              for (const part of merged.lines) consumedIds.add(part.id);
              add(extracted, [line, ...merged.lines], sameRow ? priorityScale.sameRow : priorityScale.below, `字段邻近：${match[0]}`);
            }
          }
        }
      }
    }
  };
  gather(LABELS);
  for (const rule of matched) {
    if (rule.labels) gather(rule.labels, rule.id);
    if (rule.fallbackDateLabels) {
      gather({ paymentDate: rule.fallbackDateLabels, paymentTime: rule.fallbackDateLabels }, rule.id, { direct: 60, sameRow: 55, below: 45 });
    }
  }
  if (documentKind === 'invoice') {
    const sellers = usable.filter((line) => /^(?:销售方|销方)(?:信息)?[:：]?$/.test(compact(line.text)));
    const buyers = usable.filter((line) => /购买方|购方信息/.test(compact(line.text)));
    for (const seller of sellers) {
      const anchor = lineBox(seller), h = Math.max(16, Math.min(40, anchor.bottom - anchor.y));
      for (const name of usable) {
        const at = lineBox(name), source = normalized(name.text);
        if (!/^名称[:：]/.test(source) || at.x < anchor.x - h || at.y < anchor.y - h || at.y > anchor.bottom + h * 4) continue;
        const distance = (box: ReturnType<typeof lineBox>) => Math.abs(at.y - box.y) + Math.abs(at.x - box.x);
        if (buyers.some((buyer) => distance(lineBox(buyer)) < distance(anchor))) continue;
        const value = source.replace(/^名称[:：]\s*/, '').split(/纳税人识别号|统一社会信用代码|地址|电话/)[0]!;
        for (const merchant of extract('merchant', value)) candidates.merchant.push({ value: merchant, lineIds: [seller.id, name.id], priority: 90, reason: '销售方信息区的名称', ruleId: 'cn.invoice.v1' });
      }
    }
  }
  let signedAmountLine: OcrLine | undefined;
  if (documentKind === 'payment' && /支付成功|交易成功|付款成功/.test(text) && !/收入|收款成功|转账|充值|提现/.test(text)) {
    const consumedSigned = new Set<string>();
    for (const line of usable) {
      if (consumedSigned.has(line.id)) continue;
      const merged = mergeInlineAmountFragments(line, usable);
      const signed = /^[-−]\s*[¥￥]?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?)(?:\s*元)?$/.exec(merged.text);
      if (signed && matched.some((rule) => rule.signedExpense) && D(signed[1]!.replaceAll(',', '')).gt(0)) {
        for (const part of merged.lines) consumedSigned.add(part.id);
        signedAmountLine ??= line;
        candidates.amount.push({ value: D(signed[1]!.replaceAll(',', '')).toString(), lineIds: merged.lines.map((row) => row.id), priority: 100, reason: '已成功支付账单中的负号支出金额', ruleId: matched.find((rule) => rule.signedExpense)!.id });
      }
    }
  }
  if (documentKind === 'payment' && candidates.merchant.length === 0 && signedAmountLine) {
    const amountBox = lineBox(signedAmountLine);
    const amountH = Math.max(20, amountBox.bottom - amountBox.y);
    const header = usable
      .filter((line) => line.id !== signedAmountLine!.id)
      .map((line) => ({ line, box: lineBox(line), text: normalized(line.text) }))
      .filter(({ box, text: value }) => (
        box.bottom <= amountBox.y + amountH * 0.4
        && amountBox.y - box.bottom <= Math.max(180, amountH * 4)
        && !PAYMENT_HEADER_NOISE.test(value)
        && !/^[-−+\d¥￥$€.,\s元]+$/.test(value)
        && extract('merchant', value).length > 0
      ))
      .sort((left, right) => (amountBox.y - left.box.bottom) - (amountBox.y - right.box.bottom))[0];
    if (header) {
      candidates.merchant.push({
        value: extract('merchant', header.text)[0]!,
        lineIds: [header.line.id],
        priority: 70,
        reason: '支付账单顶部商户标题',
        ruleId: matched.find((rule) => rule.signedExpense)?.id,
      });
    }
  }
  let storeHeaderLine: OcrLine | undefined;
  if (documentKind === 'order' && candidates.merchant.length === 0) {
    const enterStoreLines = usable.filter((line) => /^进店\s*[>›》]?$/.test(normalized(line.text)));
    for (const line of usable) {
      const textValue = normalized(line.text);
      if (/^进店\s*[>›》]?$/.test(textValue)) continue;
      const arrowMatch = /^(.{2,44}?)\s*[>›》]$/.exec(textValue);
      const box = lineBox(line);
      const h = Math.max(18, box.bottom - box.y);
      const midY = (box.y + box.bottom) / 2;
      const besideEnterStore = enterStoreLines.some((btn) => {
        const at = lineBox(btn);
        return btn.id !== line.id
          && at.x > box.x
          && !PRODUCT_BELOW_STORE_NOISE.test(textValue)
          && Math.abs((at.y + at.bottom) / 2 - midY) <= Math.max(h, at.bottom - at.y) * 0.85;
      });
      const rawName = (arrowMatch ? arrowMatch[1]! : textValue)
        .replace(STORE_BADGE_PREFIX, '')
        .replace(/(?:\s*(?:12\.12|11\.11|618|百亿补贴|品牌))+$/g, '')
        .replace(/(旗舰店|官方店|专卖店|专营店)\s*\1$/, '$1')
        .trim();
      const standaloneStore = !arrowMatch && !besideEnterStore && /(?:旗舰店|专卖店|专营店|官方店)$/.test(rawName) && rawName.length >= 4 && rawName.length <= 32;
      if (!arrowMatch && !besideEnterStore && !standaloneStore) continue;
      if (besideEnterStore || standaloneStore || STORE_HEADER_CUE.test(rawName)) {
        for (const merchant of extract('merchant', rawName)) {
          storeHeaderLine ??= line;
          candidates.merchant.push({ value: merchant, lineIds: [line.id], priority: 70, reason: '订单页店铺标题栏' });
        }
      }
    }
  }
  if (documentKind === 'order' && candidates.product.length === 0 && storeHeaderLine) {
    const storeBox = lineBox(storeHeaderLine);
    const storeH = Math.max(20, storeBox.bottom - storeBox.y);
    const productLine = usable
      .filter((line) => line.id !== storeHeaderLine!.id)
      .map((line) => ({ line, box: lineBox(line), text: normalized(line.text) }))
      .filter(({ box, text: value }) => (
        box.y >= storeBox.bottom - 2
        && box.y - storeBox.bottom <= Math.max(300, storeH * 7)
        && value.length >= 4
        && !PRODUCT_BELOW_STORE_NOISE.test(value)
        && !NEIGHBOR_LABEL_NOISE.test(compact(value))
        && extract('product', value.replace(PRODUCT_BADGE_PREFIX, '').trim()).length > 0
      ))
      .sort((left, right) => left.box.y - right.box.y || left.box.x - right.box.x)[0];
    if (productLine) {
      candidates.product.push({
        value: extract('product', productLine.text.replace(PRODUCT_BADGE_PREFIX, '').trim())[0]!,
        lineIds: [productLine.line.id],
        priority: 65,
        reason: '店铺标题下方商品名称',
      });
    }
  }
  if (documentKind === 'order' && candidates.product.length === 0 && matched.some((rule) => rule.platform === 'xianyu')) {
    const priceAnchor = usable.find((line) => /^(?:成交价|预估到手|我实付款)/.test(normalized(line.text)));
    if (priceAnchor) {
      const anchorBox = lineBox(priceAnchor);
      const anchorH = Math.max(20, anchorBox.bottom - anchorBox.y);
      const productLine = usable
        .filter((line) => line.id !== priceAnchor.id)
        .map((line) => ({ line, box: lineBox(line), text: normalized(line.text) }))
        .filter(({ box, text: value }) => (
          box.bottom <= anchorBox.y + 4
          && anchorBox.y - box.bottom <= Math.max(280, anchorH * 7)
          && value.length >= 4
          && !/^(?:交易成功|评价完成|感谢使用闲鱼|\(已到达)/.test(value)
          && !PRODUCT_BELOW_STORE_NOISE.test(value)
          && !NEIGHBOR_LABEL_NOISE.test(compact(value))
          && extract('product', value).length > 0
        ))
        .sort((left, right) => left.box.y - right.box.y || left.box.x - right.box.x)[0];
      if (productLine) {
        candidates.product.push({
          value: extract('product', productLine.text)[0]!,
          lineIds: [productLine.line.id],
          priority: 65,
          reason: '闲鱼成交价上方宝贝标题',
          ruleId: 'xianyu.order.v1',
        });
      }
    }
  }
  for (const line of usable) {
    // Never turn a bare total, date, or the largest number into a paid amount.
    const currency = /\b(CNY|RMB|USD|EUR|JPY)\b/i.exec(normalized(line.text));
    if (currency && /实付|付款金额|支付金额|实际支付|价税合计/.test(line.text)) candidates.currency.push({ value: currency[1]!.toUpperCase().replace('RMB', 'CNY'), lineIds: [line.id], priority: 100, reason: '明确币种代码' });
  }
  const states: ParsedOrder['paymentState'][] = [];
  if (/待付款|等待付款|尚未支付|未付款|待支付|等待买家付款|应付未付/.test(text)) states.push('unpaid');
  if (/交易关闭|订单关闭|已取消|订单取消|发票作废|已作废/.test(text)) states.push('closed');
  if (/退款成功|已退款|退款中|退款完成|部分退款|红字发票|负数发票|红冲/.test(text)) states.push('refunded');
  if (/已付款|付款成功|支付成功|交易成功|交易完成|已支付|实付款|实付金额|已完成|已签收|待收货|待发货|已发货|卖家已发货|派送中|拼单成功|拼单已拼成|已送达|已按时送达|\d+分钟送达|已核销|订单已送到指定位置|已送到|打包中|预计\d+小时内发货/.test(text)) states.push('paid');
  const distinct = [...new Set(states)];
  const paymentState = distinct.length > 1 ? 'ambiguous' : distinct[0] ?? 'unknown';
  const fields = Object.fromEntries(Object.entries(candidates).map(([key, values]) => [key, field(values)])) as ParsedOrder['fields'];
  const platforms = [...new Set(matched.map((rule) => rule.platform).filter((platform) => platform !== 'unknown'))];
  const warnings: string[] = [];
  if (paymentState !== 'paid') warnings.push(paymentState === 'unknown' ? '付款状态未识别，请核对是否已经支付。' : '订单状态需要处理，不能直接当作普通已付款支出。');
  if (fields.amount.state === 'ambiguous') warnings.push('检测到多个实付金额，请核对是否包含不同订单。');
  if (fields.orderNumber.state === 'ambiguous') warnings.push('检测到多个订单号，请核对图片范围。');
  if (fields.invoiceNumber.state === 'ambiguous' || fields.invoiceCode.state === 'ambiguous') warnings.push('检测到多个发票号码或代码，请分别处理，避免合并不同发票。');
  if (fields.currency.state === 'missing') warnings.push('未确认币种，货币符号不足以确定币种。');
  if (documentKind === 'invoice') warnings.unshift('这是发票，价税合计不等于已付款；开票日期独立保存，不替代交易日期。请核对是否已记过对应订单。');
  if (documentKind === 'payment' && /收入|收款成功|转账|充值|提现/.test(text)) warnings.unshift('账单可能是收入、转账或充值，请核对业务类型，不能仅凭金额判断支出。');
  if (platforms.includes('xianyu') && /买家昵称|联系买家|预估到手/.test(text)) warnings.unshift('这是闲鱼卖出订单（收入），请核对交易类型是否为收入。');
  return { platform: platforms.length === 1 ? platforms[0]! : 'unknown', documentKind, fields, paymentState, ruleIds: matched.map((rule) => rule.id), warnings };
}
