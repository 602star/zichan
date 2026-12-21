/**
 * Configurable email templates and branding for the sync server.
 *
 * Every template ships with a complete 「有本 · 大福帳」 default and can be
 * customized online by the server owner. Overrides are stored as JSON in the
 * server settings table and merged over defaults at render time so upgrades
 * never break existing deployments.
 */
import {
  EMAIL_THEME,
  escapeEmailHtml,
  renderLedgerEmailShell,
  renderNoticeEmailHtml,
  renderVerificationCodeEmailHtml,
} from './email-theme.js';

export type EmailTemplateCategory = 'security' | 'onboarding' | 'ledger' | 'ops';

export type EmailTemplateKey =
  | 'email_verify'
  | 'password_reset'
  | 'new_device_login'
  | 'password_changed'
  | 'welcome'
  | 'invite_code'
  | 'ledger_report'
  | 'backup_reminder'
  | 'alert_notice'
  | 'general_notice';

export interface EmailTemplateVariable {
  name: string;
  label: string;
  required?: boolean;
  sample: string;
}

export interface EmailTemplateContent {
  enabled: boolean;
  subject: string;
  badge: string;
  sealText: string;
  title: string;
  body: string;
  validityNote: string;
  safetyNote: string;
  footerText: string;
}

export type EmailTemplateOverride = Partial<EmailTemplateContent>;

export interface EmailTemplateDefinition {
  key: EmailTemplateKey;
  category: EmailTemplateCategory;
  categoryLabel: string;
  name: string;
  description: string;
  kind: 'verification' | 'notice' | 'report';
  toggleable: boolean;
  variables: readonly EmailTemplateVariable[];
  defaults: EmailTemplateContent;
}

export interface EmailBranding {
  brandName: string;
  fromName: string;
  replyTo: string;
  subjectPrefix: string;
  accentColor: string;
  footerText: string;
  defaultTestRecipient: string;
}

export const DEFAULT_EMAIL_BRANDING: EmailBranding = {
  brandName: '有本',
  fromName: '有本账本',
  replyTo: '',
  subjectPrefix: '',
  accentColor: EMAIL_THEME.accent,
  footerText: '有本 · 大福帳 · 个人收支与多资产总账',
  defaultTestRecipient: '',
};

const EMAIL_ADDR_RE = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const EMAIL_TEMPLATES: readonly EmailTemplateDefinition[] = [
  {
    key: 'email_verify',
    category: 'security',
    categoryLabel: '账号安全',
    name: '邮箱绑定验证码',
    description: '用户绑定或更换电子邮箱时发送的 8 位一次性验证码。',
    kind: 'verification',
    toggleable: false,
    variables: [
      { name: 'code', label: '验证码', required: true, sample: '48291036' },
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'expiresMinutes', label: '有效分钟数', sample: '10' },
    ],
    defaults: {
      enabled: true,
      subject: '资产账本邮箱验证码',
      badge: '邮箱身份验证',
      sealText: '邮箱核验',
      title: '验证绑定邮箱',
      body: '您正在为账号 {{username}} 绑定或验证电子邮箱，请在页面中输入下方验证码：',
      validityNote: '该验证码 {{expiresMinutes}} 分钟内有效。',
      safetyNote: '若您没有请求验证此邮箱，请忽略此邮件。',
      footerText: '有本 · 大福帳 · 个人收支与多资产总账（此为系统安全通知，请勿直接回复）',
    },
  },
  {
    key: 'password_reset',
    category: 'security',
    categoryLabel: '账号安全',
    name: '找回密码重置码',
    description: '用户通过已验证邮箱申请重置登录密码时发送的一次性重置码。',
    kind: 'verification',
    toggleable: false,
    variables: [
      { name: 'code', label: '一次性重置码', required: true, sample: 'a8K2mPq9R4xL7vN1wZ5cB3yT' },
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'expiresMinutes', label: '有效分钟数', sample: '15' },
    ],
    defaults: {
      enabled: true,
      subject: '资产账本账号密码重置码',
      badge: '账号安全验证',
      sealText: '安全核验',
      title: '重置账号密码',
      body: '您正在请求重置账号 {{username}} 的登录密码，请在页面中输入下方一次性重置码：',
      validityNote: '该重置码 {{expiresMinutes}} 分钟内有效，且仅可使用一次。',
      safetyNote: '若您没有发起密码重置，请忽略此邮件并检查账号安全。',
      footerText: '有本 · 大福帳 · 个人收支与多资产总账（此为系统安全通知，请勿直接回复）',
    },
  },
  {
    key: 'new_device_login',
    category: 'security',
    categoryLabel: '账号安全',
    name: '新设备登录提醒',
    description: '账号在新的设备或客户端成功登录且已验证邮箱时发送的安全提醒。',
    kind: 'notice',
    toggleable: true,
    variables: [
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'deviceName', label: '设备名称', sample: 'Windows 桌面端 (Chrome)' },
      { name: 'ip', label: '登录 IP', sample: '203.0.113.42' },
      { name: 'time', label: '登录时间', sample: '2026-12-21 12:30:00' },
    ],
    defaults: {
      enabled: true,
      subject: '新设备登录提醒',
      badge: '账号安全提醒',
      sealText: '登录提醒',
      title: '检测到新设备登录',
      body: '您的账号 {{username}} 刚刚在新设备上完成登录。\n\n设备：{{deviceName}}\n来源 IP：{{ip}}\n时间：{{time}}\n\n如果这是您本人操作，无需任何处理；若非本人登录，请立即修改密码并下线陌生设备。',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 大福帳 · 账号安全自动通知',
    },
  },
  {
    key: 'password_changed',
    category: 'security',
    categoryLabel: '账号安全',
    name: '密码修改安全确认',
    description: '账号登录密码通过修改或重置生效后发送的安全确认通知。',
    kind: 'notice',
    toggleable: true,
    variables: [
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'ip', label: '操作 IP', sample: '203.0.113.42' },
      { name: 'time', label: '修改时间', sample: '2026-12-21 12:35:00' },
    ],
    defaults: {
      enabled: true,
      subject: '账号密码已修改',
      badge: '账号安全确认',
      sealText: '安全变更',
      title: '您的登录密码已更新',
      body: '您的账号 {{username}} 已于 {{time}}（来源 IP：{{ip}}）完成登录密码修改。\n\n如非您本人操作，请尽快联系服务器管理员冻结账号或重置密码。',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 大福帳 · 账号安全自动通知',
    },
  },
  {
    key: 'welcome',
    category: 'onboarding',
    categoryLabel: '用户运营',
    name: '新用户欢迎邮件',
    description: '用户首次完成邮箱验证后自动发送的欢迎与上手指引邮件。',
    kind: 'notice',
    toggleable: true,
    variables: [
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'serverUrl', label: '服务地址', sample: 'https://ledger.example.com' },
    ],
    defaults: {
      enabled: false,
      subject: '欢迎使用有本账本',
      badge: '欢迎启用',
      sealText: '开卷记账',
      title: '欢迎加入有本，{{username}}',
      body: '您的电子邮箱已验证成功，现已开启端到端加密同步、账本周期报表与账号安全找回能力。\n\n您可以随时访问 {{serverUrl}} 开始记录日常收支与多资产变动，并在「我的账号 → 报告与提醒」中按需开启周报或月报。',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 大福帳 · 个人收支与多资产总账',
    },
  },
  {
    key: 'invite_code',
    category: 'onboarding',
    categoryLabel: '用户运营',
    name: '邀请码发放邮件',
    description: '管理员在后台「邀请码」页面向受邀人发送注册邀请码时使用的邮件。',
    kind: 'verification',
    toggleable: false,
    variables: [
      { name: 'inviteCode', label: '邀请码', required: true, sample: 'ZC-8H4K-9M2P' },
      { name: 'inviter', label: '邀请人', sample: 'admin' },
      { name: 'inviteNote', label: '邀请备注', sample: '家庭账本成员邀请' },
      { name: 'expiresAt', label: '有效期', sample: '2026-12-28 23:59' },
      { name: 'serverUrl', label: '注册地址', sample: 'https://ledger.example.com' },
    ],
    defaults: {
      enabled: true,
      subject: '您收到一枚有本账本注册邀请码',
      badge: '专属邀请',
      sealText: '诚邀入账',
      title: '邀请您注册有本账本',
      body: '{{inviter}} 邀请您加入有本账本（{{inviteNote}}）。请在注册页面输入下方邀请码：',
      validityNote: '注册入口：{{serverUrl}}\n有效期至：{{expiresAt}}',
      safetyNote: '请妥善保管该邀请码，切勿随意转发给无关人员。',
      footerText: '有本 · 大福帳 · 邀请注册通知',
    },
  },
  {
    key: 'ledger_report',
    category: 'ledger',
    categoryLabel: '账本业务',
    name: '周期账本报表',
    description: '定期推送给用户的周报、月报与年报邮件（可自定义主题、印章与页脚）。',
    kind: 'report',
    toggleable: false,
    variables: [
      { name: 'periodLabel', label: '报表周期标题', sample: '2026 年 12 月账本总结' },
      { name: 'fromDate', label: '起始日期', sample: '2026-12-01' },
      { name: 'toDate', label: '结束日期', sample: '2026-12-21' },
      { name: 'transactionCount', label: '交易笔数', sample: '42' },
    ],
    defaults: {
      enabled: true,
      subject: '{{periodLabel}} · 账本收支报告',
      badge: '周期清册',
      sealText: '有本清册',
      title: '{{periodLabel}}',
      body: '周期：{{fromDate}} 至 {{toDate}} · 共 {{transactionCount}} 笔记录',
      validityNote: '',
      safetyNote: '',
      footerText: '本报告由您在有本中主动开启的定时统计自动生成，可在「我的账号 → 报告与提醒」中随时调整周期或关闭。',
    },
  },
  {
    key: 'backup_reminder',
    category: 'ledger',
    categoryLabel: '账本业务',
    name: '备份提醒与状态通知',
    description: '管理员手动或定时触发的账本备份提醒及备份状态通知邮件。',
    kind: 'notice',
    toggleable: true,
    variables: [
      { name: 'username', label: '账号名', sample: 'linmei' },
      { name: 'backupSummary', label: '备份说明', sample: '建议定期导出本地加密备份，并核对恢复口令。' },
      { name: 'time', label: '通知时间', sample: '2026-12-21 12:40:00' },
    ],
    defaults: {
      enabled: true,
      subject: '账本备份提醒',
      badge: '数据安全提醒',
      sealText: '备份提示',
      title: '请定期备份您的账本数据',
      body: '您好 {{username}}：\n\n{{backupSummary}}\n\n通知时间：{{time}}',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 大福帳 · 数据安全提醒',
    },
  },
  {
    key: 'alert_notice',
    category: 'ops',
    categoryLabel: '系统运维',
    name: '服务器告警与恢复通知',
    description: '监控规则触发告警或恢复正常时发送给运维邮箱的通知邮件。',
    kind: 'notice',
    toggleable: false,
    variables: [
      { name: 'summary', label: '告警摘要', sample: '[warning] 磁盘空间使用率超过 85%' },
      { name: 'rule', label: '规则名', sample: 'disk_usage_high' },
      { name: 'scope', label: '作用范围', sample: 'storage' },
      { name: 'severity', label: '告警级别', sample: 'warning' },
      { name: 'state', label: '当前状态', sample: 'active' },
      { name: 'time', label: '触发时间', sample: '2026-12-21 12:45:00' },
    ],
    defaults: {
      enabled: true,
      subject: '{{summary}}',
      badge: '服务器运维告警',
      sealText: '运维告警',
      title: '{{summary}}',
      body: '规则：{{rule}}\n范围：{{scope}}\n级别：{{severity}} · 状态：{{state}}\n时间：{{time}}',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 服务器管理后台自动告警，可在管理后台「告警中心」查看详情。',
    },
  },
  {
    key: 'general_notice',
    category: 'ops',
    categoryLabel: '系统运维',
    name: '通用系统通知与测试邮件',
    description: '系统公告、配额提醒及后台 SMTP 连接测试使用的默认通知模板。',
    kind: 'notice',
    toggleable: false,
    variables: [
      { name: 'title', label: '通知标题', sample: 'SMTP 邮件通道测试成功' },
      { name: 'body', label: '通知正文', sample: '这是一封来自有本管理后台的测试邮件。如果您收到此信，说明 SMTP 服务器连接、认证与投递均工作正常。' },
      { name: 'time', label: '发送时间', sample: '2026-12-21 12:50:00' },
    ],
    defaults: {
      enabled: true,
      subject: '{{title}}',
      badge: '同步服务通知',
      sealText: '系统通知',
      title: '{{title}}',
      body: '{{body}}\n\n发送时间：{{time}}',
      validityNote: '',
      safetyNote: '',
      footerText: '有本 · 大福帳 · 同步服务通知',
    },
  },
] as const;

const TEMPLATE_BY_KEY = new Map<EmailTemplateKey, EmailTemplateDefinition>(
  EMAIL_TEMPLATES.map((tpl) => [tpl.key, tpl]),
);

export function isEmailTemplateKey(value: string): value is EmailTemplateKey {
  return TEMPLATE_BY_KEY.has(value as EmailTemplateKey);
}

export function getEmailTemplateDefinition(key: EmailTemplateKey): EmailTemplateDefinition {
  const found = TEMPLATE_BY_KEY.get(key);
  if (!found) throw new Error(`未知的邮件模板：${key}`);
  return found;
}

export function parseEmailBranding(raw: unknown): EmailBranding {
  let obj: Record<string, unknown> | undefined;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = undefined;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return { ...DEFAULT_EMAIL_BRANDING };
  const str = (key: keyof EmailBranding, fallback: string, maxLen: number): string => {
    const val = obj?.[key];
    return typeof val === 'string' ? val.trim().slice(0, maxLen) : fallback;
  };
  const brandName = str('brandName', DEFAULT_EMAIL_BRANDING.brandName, 40) || DEFAULT_EMAIL_BRANDING.brandName;
  const fromName = str('fromName', DEFAULT_EMAIL_BRANDING.fromName, 60) || DEFAULT_EMAIL_BRANDING.fromName;
  const replyTo = str('replyTo', '', 254);
  const subjectPrefix = str('subjectPrefix', '', 40);
  const accentCandidate = str('accentColor', DEFAULT_EMAIL_BRANDING.accentColor, 16);
  const accentColor = HEX_COLOR_RE.test(accentCandidate) ? accentCandidate : DEFAULT_EMAIL_BRANDING.accentColor;
  const footerText = str('footerText', DEFAULT_EMAIL_BRANDING.footerText, 240) || DEFAULT_EMAIL_BRANDING.footerText;
  const defaultTestRecipient = str('defaultTestRecipient', '', 254);
  return {
    brandName,
    fromName,
    replyTo: replyTo && EMAIL_ADDR_RE.test(replyTo) ? replyTo : '',
    subjectPrefix,
    accentColor,
    footerText,
    defaultTestRecipient: defaultTestRecipient && EMAIL_ADDR_RE.test(defaultTestRecipient) ? defaultTestRecipient : '',
  };
}

export function validateEmailBrandingInput(raw: unknown): EmailBranding {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('邮件外观配置格式无效');
  }
  const obj = raw as Record<string, unknown>;
  const read = (field: string, label: string, maxLen: number, required = false): string => {
    const value = typeof obj[field] === 'string' ? obj[field].trim() : '';
    if (/[\r\n]/.test(value)) throw new Error(`${label}不能包含换行符`);
    if (required && !value) throw new Error(`${label}不能为空`);
    if (value.length > maxLen) throw new Error(`${label}长度不能超过 ${maxLen} 个字符`);
    return value;
  };
  const brandName = read('brandName', '品牌名', 40, true);
  const fromName = read('fromName', '发件人显示名', 60, true);
  const replyTo = read('replyTo', '回复地址 (Reply-To)', 254);
  if (replyTo && !EMAIL_ADDR_RE.test(replyTo)) throw new Error('回复地址 (Reply-To) 格式无效');
  const subjectPrefix = read('subjectPrefix', '主题前缀', 40);
  const accentColor = read('accentColor', '主色调', 16, true);
  if (!HEX_COLOR_RE.test(accentColor)) throw new Error('主色调必须是 6 位十六进制颜色，例如 #b63226');
  const footerText = read('footerText', '统一页脚署名', 240, true);
  const defaultTestRecipient = read('defaultTestRecipient', '默认测试收件邮箱', 254);
  if (defaultTestRecipient && !EMAIL_ADDR_RE.test(defaultTestRecipient)) {
    throw new Error('默认测试收件邮箱格式无效');
  }
  return { brandName, fromName, replyTo, subjectPrefix, accentColor, footerText, defaultTestRecipient };
}

export function parseEmailTemplateOverrides(raw: unknown): Partial<Record<EmailTemplateKey, EmailTemplateOverride>> {
  let obj: Record<string, unknown> | undefined;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = undefined;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return {};
  const result: Partial<Record<EmailTemplateKey, EmailTemplateOverride>> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!isEmailTemplateKey(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    const override: EmailTemplateOverride = {};
    if (typeof rec.enabled === 'boolean') override.enabled = rec.enabled;
    for (const field of ['subject', 'badge', 'sealText', 'title', 'body', 'validityNote', 'safetyNote', 'footerText'] as const) {
      if (typeof rec[field] === 'string') override[field] = rec[field];
    }
    if (Object.keys(override).length > 0) result[key] = override;
  }
  return result;
}

export function resolveEmailTemplate(
  key: EmailTemplateKey,
  overrides: Partial<Record<EmailTemplateKey, EmailTemplateOverride>> = {},
  draft?: EmailTemplateOverride,
): { definition: EmailTemplateDefinition; effective: EmailTemplateContent; customized: boolean } {
  const definition = getEmailTemplateDefinition(key);
  const stored = overrides[key];
  const effective: EmailTemplateContent = {
    ...definition.defaults,
    ...(stored ?? {}),
    ...(draft ?? {}),
  };
  if (!definition.toggleable) effective.enabled = true;
  return {
    definition,
    effective,
    customized: Boolean(stored && Object.keys(stored).length > 0),
  };
}

export function validateEmailTemplateInput(key: EmailTemplateKey, raw: unknown): EmailTemplateOverride {
  const def = getEmailTemplateDefinition(key);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模板内容格式无效');
  }
  const obj = raw as Record<string, unknown>;
  const singleLine = (field: keyof EmailTemplateContent, label: string, maxLen: number, required = false): string => {
    const val = typeof obj[field] === 'string' ? obj[field].trim() : String(def.defaults[field] ?? '');
    if (/[\r\n]/.test(val)) throw new Error(`${label}不能包含换行符`);
    if (required && !val) throw new Error(`${label}不能为空`);
    if (val.length > maxLen) throw new Error(`${label}长度不能超过 ${maxLen} 个字符`);
    return val;
  };
  const multiLine = (field: keyof EmailTemplateContent, label: string, maxLen: number, required = false): string => {
    const val = typeof obj[field] === 'string' ? obj[field].trim() : String(def.defaults[field] ?? '');
    if (required && !val) throw new Error(`${label}不能为空`);
    if (val.length > maxLen) throw new Error(`${label}长度不能超过 ${maxLen} 个字符`);
    return val;
  };

  const enabled = def.toggleable ? (typeof obj.enabled === 'boolean' ? obj.enabled : def.defaults.enabled) : true;
  const subject = singleLine('subject', '邮件主题', 160, true);
  const badge = singleLine('badge', '眉标文案', 40, true);
  const sealText = singleLine('sealText', '印章文字', 12, true);
  const title = singleLine('title', '邮件标题', 120, true);
  const body = multiLine('body', '正文 / 引导语', 4000, true);
  const validityNote = multiLine('validityNote', '有效期或附加说明', 1000, false);
  const safetyNote = multiLine('safetyNote', '安全提示', 1000, false);
  const footerText = singleLine('footerText', '页脚说明', 240, true);

  // Verification templates render the code in the prominent box automatically,
  // so only require explicit {{var}} checks when the variable is NOT rendered by the code box.
  const combined = `${subject}\n${title}\n${body}\n${validityNote}\n${safetyNote}`;
  for (const variable of def.variables) {
    if (!variable.required) continue;
    if (def.kind === 'verification' && (variable.name === 'code' || variable.name === 'inviteCode')) continue;
    if (!combined.includes(`{{${variable.name}}}`)) {
      throw new Error(`模板必须包含必填变量 {{${variable.name}}}（${variable.label}）`);
    }
  }

  return { enabled, subject, badge, sealText, title, body, validityNote, safetyNote, footerText };
}

export function interpolateTemplate(template: string, vars: Record<string, string | number | undefined>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, name: string) => {
    const value = vars[name];
    return value == null ? '' : String(value);
  });
}

export function applySubjectPrefix(subject: string, branding: EmailBranding): string {
  const prefix = branding.subjectPrefix.trim();
  if (!prefix) return subject;
  return subject.startsWith(prefix) ? subject : `${prefix} ${subject}`;
}

export function renderEmailTemplate(
  key: EmailTemplateKey,
  vars: Record<string, string | number | undefined>,
  options: {
    branding?: EmailBranding;
    overrides?: Partial<Record<EmailTemplateKey, EmailTemplateOverride>>;
    overrideDraft?: EmailTemplateOverride;
    detailBlock?: string;
    tone?: 'accent' | 'warning' | 'danger' | 'positive';
    customReportBodyHtml?: string;
  } = {},
): { enabled: boolean; subject: string; text: string; html: string } {
  const branding = options.branding ?? DEFAULT_EMAIL_BRANDING;
  const { definition, effective } = resolveEmailTemplate(key, options.overrides, options.overrideDraft);
  const subject = applySubjectPrefix(interpolateTemplate(effective.subject, vars).replace(/[\r\n]+/g, ' ').trim(), branding);
  const badge = interpolateTemplate(effective.badge, vars).trim();
  const sealText = interpolateTemplate(effective.sealText, vars).trim();
  const title = interpolateTemplate(effective.title, vars).trim();
  const body = interpolateTemplate(effective.body, vars).trim();
  const validityNote = interpolateTemplate(effective.validityNote, vars).trim();
  const safetyNote = interpolateTemplate(effective.safetyNote, vars).trim();
  const footerText = interpolateTemplate(effective.footerText || branding.footerText, vars).trim() || branding.footerText;

  if (definition.kind === 'verification') {
    const code = String(vars.code ?? vars.inviteCode ?? '');
    const html = renderVerificationCodeEmailHtml({
      brandName: branding.brandName,
      badge,
      sealText,
      title,
      lead: body,
      code,
      validityNote,
      safetyNote,
      accentColor: branding.accentColor,
      footerText,
    });
    const text = [body, code, validityNote, safetyNote].filter(Boolean).join('\n\n');
    return { enabled: effective.enabled, subject, text, html };
  }

  if (definition.kind === 'report') {
    const bodyHtml = options.customReportBodyHtml ?? `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:16px;">
        <tr>
          <td style="padding:12px 14px;background:${EMAIL_THEME.surface2};border:1px solid ${EMAIL_THEME.border};border-radius:4px;">
            <div style="font-size:12px;color:${EMAIL_THEME.fgSubtle};">本期收入</div>
            <div style="font-family:${EMAIL_THEME.fontNumeric};font-size:20px;font-weight:700;color:${EMAIL_THEME.positive};margin-top:4px;">¥ 18,600.00</div>
          </td>
          <td style="width:12px;"></td>
          <td style="padding:12px 14px;background:${EMAIL_THEME.surface2};border:1px solid ${EMAIL_THEME.border};border-radius:4px;">
            <div style="font-size:12px;color:${EMAIL_THEME.fgSubtle};">本期支出</div>
            <div style="font-family:${EMAIL_THEME.fontNumeric};font-size:20px;font-weight:700;color:${EMAIL_THEME.negative};margin-top:4px;">¥ 6,420.50</div>
          </td>
        </tr>
      </table>
      <p style="margin:0;font-size:13px;line-height:1.7;color:${EMAIL_THEME.fgMuted};">${escapeEmailHtml('以上为报表预览示例，实际发送时会自动填入用户当期收支汇总、分类 Top 5 与大额明细。')}</p>
    `;
    const html = renderLedgerEmailShell({
      brandName: branding.brandName,
      badge,
      sealText,
      title,
      subtitle: body,
      accentColor: branding.accentColor,
      maxWidth: 600,
      bodyHtml,
      footerText,
    });
    return { enabled: effective.enabled, subject, text: `${title}\n${body}`, html };
  }

  const html = renderNoticeEmailHtml({
    brandName: branding.brandName,
    badge,
    sealText,
    title,
    tone: options.tone ?? (key === 'alert_notice' ? 'warning' : 'accent'),
    accentColor: options.tone && options.tone !== 'accent' ? undefined : branding.accentColor,
    body,
    detailBlock: options.detailBlock,
    footerText,
  });
  const text = [title, body, options.detailBlock].filter(Boolean).join('\n\n');
  return { enabled: effective.enabled, subject, text, html };
}

export function sampleVariablesForTemplate(key: EmailTemplateKey): Record<string, string> {
  const def = getEmailTemplateDefinition(key);
  return Object.fromEntries(def.variables.map((v) => [v.name, v.sample]));
}

export function renderEmailTemplatePreview(
  key: EmailTemplateKey,
  options: {
    branding?: EmailBranding;
    overrides?: Partial<Record<EmailTemplateKey, EmailTemplateOverride>>;
    overrideDraft?: EmailTemplateOverride;
  } = {},
): { enabled: boolean; subject: string; text: string; html: string; sampleVariables: Record<string, string> } {
  const sampleVariables = sampleVariablesForTemplate(key);
  const rendered = renderEmailTemplate(key, sampleVariables, {
    ...options,
    detailBlock: key === 'alert_notice' ? JSON.stringify({ mount: '/data', usedPercent: 87.4, threshold: 85 }, null, 2) : undefined,
  });
  return { ...rendered, sampleVariables };
}
