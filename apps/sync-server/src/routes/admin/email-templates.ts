import { mergeChannelSecrets, parseAlertChannels, type EmailChannel } from '../../alert-channels.js';
import {
  DEFAULT_EMAIL_BRANDING,
  EMAIL_TEMPLATES,
  isEmailTemplateKey,
  parseEmailBranding,
  parseEmailTemplateOverrides,
  renderEmailTemplate,
  renderEmailTemplatePreview,
  resolveEmailTemplate,
  sampleVariablesForTemplate,
  validateEmailBrandingInput,
  validateEmailTemplateInput,
  type EmailBranding,
  type EmailTemplateKey,
  type EmailTemplateOverride,
} from '../../email-templates.js';
import { ADMIN_BODY_BYTES, readBody, send } from '../../http-util.js';
import { sendEmail } from '../../smtp-client.js';
import type { AdminRouteContext, AdminRouteRequest } from './helpers.js';

const EMAIL_RE = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;

function readBranding(ctx: AdminRouteContext): EmailBranding {
  return parseEmailBranding(ctx.settings.settings.effective('emailBranding'));
}

function readOverrides(ctx: AdminRouteContext): Partial<Record<EmailTemplateKey, EmailTemplateOverride>> {
  return parseEmailTemplateOverrides(ctx.settings.settings.effective('emailTemplates'));
}

function listEmailChannels(ctx: AdminRouteContext): EmailChannel[] {
  try {
    return parseAlertChannels(ctx.settings.settings.effective('alertChannels'))
      .filter((channel): channel is EmailChannel => channel.kind === 'email');
  } catch {
    return [];
  }
}

export async function handleAdminEmailRoutes(request: AdminRouteRequest, ctx: AdminRouteContext): Promise<void> {
  const { req, res, suffix, parts, auth, requestId } = request;
  const { deps, store, settings, log } = ctx;

  if (req.method === 'GET' && suffix === '/email/templates') {
    const branding = readBranding(ctx);
    const overrides = readOverrides(ctx);
    const channels = listEmailChannels(ctx).map((channel) => ({
      name: channel.name,
      host: channel.host,
      port: channel.port,
      from: channel.from,
      to: channel.to,
      enabled: channel.enabled,
      secure: channel.secure,
    }));
    const templates = EMAIL_TEMPLATES.map((def) => {
      const resolved = resolveEmailTemplate(def.key, overrides);
      return {
        key: def.key,
        category: def.category,
        categoryLabel: def.categoryLabel,
        name: def.name,
        description: def.description,
        kind: def.kind,
        toggleable: def.toggleable,
        variables: def.variables,
        defaults: def.defaults,
        effective: resolved.effective,
        customized: resolved.customized,
      };
    });
    return send(res, 200, {
      branding,
      defaultBranding: DEFAULT_EMAIL_BRANDING,
      channels,
      templates,
    });
  }

  if ((req.method === 'PUT' || req.method === 'POST') && suffix === '/email/branding') {
    if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以修改邮件外观与发信配置' });
    const body = await readBody(req, ADMIN_BODY_BYTES);
    let next: EmailBranding;
    try {
      next = validateEmailBrandingInput(body);
    } catch (error) {
      return send(res, 400, { code: 'INVALID_EMAIL_BRANDING', error: error instanceof Error ? error.message : String(error) });
    }
    await settings.settings.save({ emailBranding: JSON.stringify(next) });
    await store.mutateAdmin(auth.session.id, { action: 'settings-save', keys: ['emailBranding'] }, { requestId });
    await log('info', 'email_branding_updated', 'Email branding settings updated', { username: auth.user.username });
    return send(res, 200, { ok: true, branding: next });
  }

  if (req.method === 'DELETE' && suffix === '/email/branding') {
    if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以重置邮件外观配置' });
    await settings.settings.save({ emailBranding: '' });
    await store.mutateAdmin(auth.session.id, { action: 'settings-save', keys: ['emailBranding'] }, { requestId });
    await log('info', 'email_branding_reset', 'Email branding settings reset to default', { username: auth.user.username });
    return send(res, 200, { ok: true, branding: { ...DEFAULT_EMAIL_BRANDING } });
  }

  if ((req.method === 'PUT' || req.method === 'POST') && parts[0] === 'email' && parts[1] === 'templates' && parts[2] && parts.length === 3) {
    if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以编辑邮件模板' });
    const key = decodeURIComponent(parts[2]);
    if (!isEmailTemplateKey(key)) return send(res, 404, { code: 'TEMPLATE_NOT_FOUND', error: `未知的邮件模板：${key}` });
    const body = await readBody(req, ADMIN_BODY_BYTES);
    let validated: EmailTemplateOverride;
    try {
      validated = validateEmailTemplateInput(key, body);
    } catch (error) {
      return send(res, 400, { code: 'INVALID_EMAIL_TEMPLATE', error: error instanceof Error ? error.message : String(error) });
    }
    const current = readOverrides(ctx);
    const updated = { ...current, [key]: validated };
    await settings.settings.save({ emailTemplates: JSON.stringify(updated) });
    await store.mutateAdmin(auth.session.id, { action: 'settings-save', keys: [`emailTemplates.${key}`] }, { requestId });
    await log('info', 'email_template_updated', `Email template ${key} updated`, { username: auth.user.username, detail: { key } });
    const branding = readBranding(ctx);
    const resolved = resolveEmailTemplate(key, updated);
    const preview = renderEmailTemplatePreview(key, { branding, overrides: updated });
    return send(res, 200, {
      ok: true,
      template: {
        key,
        effective: resolved.effective,
        customized: resolved.customized,
      },
      preview,
    });
  }

  if (req.method === 'DELETE' && parts[0] === 'email' && parts[1] === 'templates' && parts[2] && parts.length === 3) {
    if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以恢复默认邮件模板' });
    const key = decodeURIComponent(parts[2]);
    if (!isEmailTemplateKey(key)) return send(res, 404, { code: 'TEMPLATE_NOT_FOUND', error: `未知的邮件模板：${key}` });
    const current = readOverrides(ctx);
    delete current[key];
    const serialized = Object.keys(current).length > 0 ? JSON.stringify(current) : '';
    await settings.settings.save({ emailTemplates: serialized });
    await store.mutateAdmin(auth.session.id, { action: 'settings-save', keys: [`emailTemplates.${key}`] }, { requestId });
    await log('info', 'email_template_reset', `Email template ${key} reset to default`, { username: auth.user.username, detail: { key } });
    const branding = readBranding(ctx);
    const resolved = resolveEmailTemplate(key, current);
    const preview = renderEmailTemplatePreview(key, { branding, overrides: current });
    return send(res, 200, {
      ok: true,
      template: {
        key,
        effective: resolved.effective,
        customized: resolved.customized,
      },
      preview,
    });
  }

  if (req.method === 'POST' && suffix === '/email/preview') {
    const body = await readBody(req, ADMIN_BODY_BYTES);
    const key = typeof body.templateKey === 'string' ? body.templateKey : '';
    if (!isEmailTemplateKey(key)) return send(res, 400, { code: 'TEMPLATE_NOT_FOUND', error: '请选择有效的邮件模板' });
    const storedBranding = readBranding(ctx);
    const branding = body.branding ? parseEmailBranding({ ...storedBranding, ...(body.branding as Record<string, unknown>) }) : storedBranding;
    const overrides = readOverrides(ctx);
    const draft = body.draft && typeof body.draft === 'object' && !Array.isArray(body.draft)
      ? body.draft as EmailTemplateOverride
      : undefined;
    const preview = renderEmailTemplatePreview(key, { branding, overrides, overrideDraft: draft });
    return send(res, 200, preview);
  }

  if (req.method === 'POST' && suffix === '/email/test') {
    if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以发送测试邮件' });
    const body = await readBody(req, ADMIN_BODY_BYTES);
    const to = typeof body.to === 'string' ? body.to.trim() : '';
    if (!to || to.length > 254 || !EMAIL_RE.test(to)) {
      return send(res, 400, { code: 'INVALID_EMAIL', error: '请输入有效的测试收件邮箱地址' });
    }
    const rawKey = typeof body.templateKey === 'string' && body.templateKey.trim() ? body.templateKey.trim() : 'general_notice';
    if (!isEmailTemplateKey(rawKey)) {
      return send(res, 400, { code: 'TEMPLATE_NOT_FOUND', error: `未知的邮件模板：${rawKey}` });
    }

    let channel: EmailChannel | undefined;
    if (body.draftChannel && typeof body.draftChannel === 'object' && !Array.isArray(body.draftChannel)) {
      try {
        const storedRaw = String(settings.settings.effective('alertChannels'));
        const existingChannels = storedRaw.trim() ? parseAlertChannels(storedRaw) : [];
        const draftObj: Record<string, unknown> = { ...(body.draftChannel as Record<string, unknown>), kind: 'email', enabled: true };
        if (!Array.isArray(draftObj['to']) || draftObj['to'].length === 0) draftObj['to'] = [to];
        const parsedDraft = parseAlertChannels(JSON.stringify([draftObj]));
        const merged = mergeChannelSecrets(parsedDraft, existingChannels);
        channel = merged.find((item): item is EmailChannel => item.kind === 'email');
      } catch (error) {
        return send(res, 400, { code: 'INVALID_SMTP_CHANNEL', error: error instanceof Error ? error.message : String(error) });
      }
    } else {
      const channels = listEmailChannels(ctx);
      const requestedName = typeof body.channelName === 'string' ? body.channelName.trim() : '';
      channel = requestedName
        ? channels.find((item) => item.name === requestedName)
        : channels.find((item) => item.enabled) ?? channels[0];
    }

    if (!channel) {
      return send(res, 400, { code: 'NO_SMTP_CHANNEL', error: '未找到可用的 SMTP 邮件渠道，请先在「通知渠道」中配置并启用 SMTP' });
    }

    const storedBranding = readBranding(ctx);
    const branding = body.branding && typeof body.branding === 'object' && !Array.isArray(body.branding)
      ? parseEmailBranding({ ...storedBranding, ...(body.branding as Record<string, unknown>) })
      : storedBranding;
    const overrides = readOverrides(ctx);
    const draftTemplate = body.draftTemplate && typeof body.draftTemplate === 'object' && !Array.isArray(body.draftTemplate)
      ? body.draftTemplate as EmailTemplateOverride
      : undefined;

    const sampleVars = {
      ...sampleVariablesForTemplate(rawKey),
      time: new Date().toISOString().replace('T', ' ').slice(0, 19),
    };
    const rendered = renderEmailTemplate(rawKey, sampleVars, {
      branding,
      overrides,
      overrideDraft: draftTemplate,
      detailBlock: rawKey === 'alert_notice' ? JSON.stringify({ test: true, channel: channel.name, host: channel.host }, null, 2) : undefined,
    });

    const sender = deps.emailSender ?? sendEmail;
    const startedAt = Date.now();
    try {
      await sender(channel, {
        to: [to],
        subject: `[测试] ${rendered.subject}`,
        body: rendered.text,
        html: rendered.html,
        fromName: branding.fromName,
        replyTo: branding.replyTo || undefined,
      });
      const durationMs = Date.now() - startedAt;
      await log('info', 'admin_email_test_sent', 'Admin test email sent', {
        username: auth.user.username,
        detail: { channel: channel.name, templateKey: rawKey, to, durationMs },
      });
      return send(res, 200, {
        ok: true,
        channelName: channel.name,
        templateKey: rawKey,
        to,
        subject: `[测试] ${rendered.subject}`,
        durationMs,
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const reason = error instanceof Error ? error.message : String(error);
      await log('warn', 'admin_email_test_failed', 'Admin test email failed', {
        username: auth.user.username,
        detail: { channel: channel.name, templateKey: rawKey, to, durationMs, error: reason },
      });
      return send(res, 200, {
        ok: false,
        channelName: channel.name,
        templateKey: rawKey,
        to,
        durationMs,
        error: reason,
      });
    }
  }

  if (req.method === 'POST' && suffix === '/email/send-invite') {
    if (auth.role === 'viewer') return send(res, 403, { code: 'READ_ONLY_ROLE', error: '只读运维角色不能发送邀请邮件' });
    const body = await readBody(req, ADMIN_BODY_BYTES);
    const to = typeof body.to === 'string' ? body.to.trim() : '';
    const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
    if (!to || to.length > 254 || !EMAIL_RE.test(to)) {
      return send(res, 400, { code: 'INVALID_EMAIL', error: '请输入有效的受邀人邮箱地址' });
    }
    if (!inviteCode || inviteCode.length > 120) {
      return send(res, 400, { code: 'INVALID_INVITE_CODE', error: '请提供有效的邀请码' });
    }
    const channel = listEmailChannels(ctx).find((item) => item.enabled);
    if (!channel && !deps.emailSender) {
      return send(res, 503, { code: 'NO_SMTP_CHANNEL', error: '服务器尚未配置可用的 SMTP 邮件渠道' });
    }
    const branding = readBranding(ctx);
    const overrides = readOverrides(ctx);
    const inviteNote = typeof body.inviteNote === 'string' && body.inviteNote.trim() ? body.inviteNote.trim() : '同步账本注册邀请';
    const expiresAt = typeof body.expiresAt === 'string' && body.expiresAt.trim() ? body.expiresAt.trim() : '长期有效';
    const serverUrl = typeof body.serverUrl === 'string' && body.serverUrl.trim()
      ? body.serverUrl.trim()
      : `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host ?? ''}`;
    const rendered = renderEmailTemplate('invite_code', {
      inviteCode,
      inviter: auth.user.username,
      inviteNote,
      expiresAt,
      serverUrl,
    }, { branding, overrides });
    const sender = deps.emailSender ?? sendEmail;
    try {
      await sender(channel ?? {
        kind: 'email', name: 'default', host: 'localhost', port: 25, secure: false, requireTls: false,
        ignoreTlsErrors: false, user: '', password: '', from: 'noreply@localhost', to: [to], enabled: true,
      }, {
        to: [to],
        subject: rendered.subject,
        body: rendered.text,
        html: rendered.html,
        fromName: branding.fromName,
        replyTo: branding.replyTo || undefined,
      });
      await log('info', 'invite_email_sent', 'Invite email sent to recipient', { username: auth.user.username, detail: { to } });
      return send(res, 200, { ok: true, to, subject: rendered.subject });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await log('warn', 'invite_email_failed', 'Invite email delivery failed', { username: auth.user.username, detail: { to, error: reason } });
      return send(res, 502, { code: 'EMAIL_SEND_FAILED', error: `邀请邮件发送失败：${reason}` });
    }
  }

  if (req.method === 'POST' && suffix === '/email/send-backup-reminder') {
    if (auth.role === 'viewer') return send(res, 403, { code: 'READ_ONLY_ROLE', error: '只读运维角色不能发送备份提醒邮件' });
    const body = await readBody(req, ADMIN_BODY_BYTES);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    if (!username) return send(res, 400, { code: 'INVALID_USERNAME', error: '请指定目标账号名' });
    const acctEmail = await store.accountEmail(username);
    if (!acctEmail.email || !acctEmail.verifiedAt) {
      return send(res, 400, { code: 'EMAIL_NOT_VERIFIED', error: '该账号尚未验证电子邮箱，无法发送备份提醒' });
    }
    const channel = listEmailChannels(ctx).find((item) => item.enabled);
    if (!channel && !deps.emailSender) {
      return send(res, 503, { code: 'NO_SMTP_CHANNEL', error: '服务器尚未配置可用的 SMTP 邮件渠道' });
    }
    const branding = readBranding(ctx);
    const overrides = readOverrides(ctx);
    const backupSummary = typeof body.backupSummary === 'string' && body.backupSummary.trim()
      ? body.backupSummary.trim()
      : '建议定期导出本地加密备份，并核对恢复口令，以确保多设备数据安全。';
    const rendered = renderEmailTemplate('backup_reminder', {
      username,
      backupSummary,
      time: new Date().toISOString().replace('T', ' ').slice(0, 19),
    }, { branding, overrides });
    if (!rendered.enabled) {
      return send(res, 409, { code: 'TEMPLATE_DISABLED', error: '备份提醒邮件模板当前已停用，请先在邮件模板中启用' });
    }
    const sender = deps.emailSender ?? sendEmail;
    await sender(channel ?? {
      kind: 'email', name: 'default', host: 'localhost', port: 25, secure: false, requireTls: false,
      ignoreTlsErrors: false, user: '', password: '', from: 'noreply@localhost', to: [acctEmail.email], enabled: true,
    }, {
      to: [acctEmail.email],
      subject: rendered.subject,
      body: rendered.text,
      html: rendered.html,
      fromName: branding.fromName,
      replyTo: branding.replyTo || undefined,
    });
    await log('info', 'backup_reminder_email_sent', 'Backup reminder email sent', { username: auth.user.username, detail: { target: username, to: acctEmail.email } });
    return send(res, 200, { ok: true, to: acctEmail.email, subject: rendered.subject });
  }
}
