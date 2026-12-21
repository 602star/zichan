import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EMAIL_BRANDING,
  EMAIL_TEMPLATES,
  parseEmailBranding,
  parseEmailTemplateOverrides,
  renderEmailTemplate,
  renderEmailTemplatePreview,
  resolveEmailTemplate,
  validateEmailBrandingInput,
  validateEmailTemplateInput,
} from '../src/email-templates.js';
import { buildMessage } from '../src/smtp-client.js';

describe('email templates & branding', () => {
  it('ships all 10 templates with valid HTML previews', () => {
    expect(EMAIL_TEMPLATES).toHaveLength(10);
    for (const tpl of EMAIL_TEMPLATES) {
      const preview = renderEmailTemplatePreview(tpl.key);
      expect(preview.subject.length).toBeGreaterThan(0);
      expect(preview.html).toContain('<!doctype html>');
      expect(preview.html).toContain(DEFAULT_EMAIL_BRANDING.brandName);
    }
  });

  it('applies branding prefix, custom brand name, accent color, and footer', () => {
    const branding = validateEmailBrandingInput({
      brandName: '家庭总账',
      fromName: '家庭账本助手',
      replyTo: 'admin@example.com',
      subjectPrefix: '[家庭]',
      accentColor: '#2b6079',
      footerText: '家庭内部账本系统',
      defaultTestRecipient: 'ops@example.com',
    });
    expect(parseEmailBranding(JSON.stringify(branding))).toEqual(branding);

    const rendered = renderEmailTemplate('email_verify', {
      code: '12345678',
      username: 'alice',
      expiresMinutes: 10,
    }, { branding });

    expect(rendered.subject).toBe('[家庭] 资产账本邮箱验证码');
    expect(rendered.html).toContain('家庭总账 · 邮箱身份验证');
    expect(rendered.html).toContain('#2b6079');
    expect(rendered.html).toContain('12345678');
    expect(rendered.html).toContain('alice');
  });

  it('rejects invalid branding inputs', () => {
    expect(() => validateEmailBrandingInput({
      ...DEFAULT_EMAIL_BRANDING,
      accentColor: 'red',
    })).toThrow('主色调');
    expect(() => validateEmailBrandingInput({
      ...DEFAULT_EMAIL_BRANDING,
      replyTo: 'not-an-email',
    })).toThrow('Reply-To');
  });

  it('validates and merges template overrides and honors toggleable flag', () => {
    const override = validateEmailTemplateInput('welcome', {
      enabled: false,
      subject: '欢迎加入 {{username}}',
      badge: '新成员',
      sealText: '欢迎',
      title: '你好 {{username}}',
      body: '访问 {{serverUrl}} 开始记账。',
      validityNote: '',
      safetyNote: '',
      footerText: '自定义页脚',
    });
    const parsed = parseEmailTemplateOverrides(JSON.stringify({ welcome: override }));
    const resolved = resolveEmailTemplate('welcome', parsed);
    expect(resolved.customized).toBe(true);
    expect(resolved.effective.enabled).toBe(false);

    const rendered = renderEmailTemplate('welcome', { username: 'bob', serverUrl: 'https://a.test' }, { overrides: parsed });
    expect(rendered.enabled).toBe(false);
    expect(rendered.subject).toBe('欢迎加入 bob');
    expect(rendered.html).toContain('https://a.test');

    // Non-toggleable templates stay enabled even if enabled: false is passed.
    const verifyOverride = validateEmailTemplateInput('email_verify', {
      enabled: false,
      subject: '验证码',
      badge: '核验',
      sealText: '核验',
      title: '验证邮箱',
      body: '请输入验证码：',
      validityNote: '10 分钟有效',
      safetyNote: '请勿泄露',
      footerText: '页脚',
    });
    expect(verifyOverride.enabled).toBe(true);
  });

  it('encodes UTF-8 fromName and includes Reply-To header in SMTP message', () => {
    const raw = buildMessage({
      from: 'noreply@example.com',
      fromName: '有本账本',
      replyTo: 'support@example.com',
      to: ['user@example.com'],
      subject: '测试主题',
      body: '正文',
      messageId: '<test@zichan>',
      date: 'Mon, 21 Dec 2026 04:50:00 GMT',
    });
    expect(raw).toContain('From: =?UTF-8?B?');
    expect(raw).toContain('<noreply@example.com>');
    expect(raw).toContain('Reply-To: <support@example.com>');
  });
});
