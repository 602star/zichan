import { useEffect, useMemo, useRef, useState } from 'react';
import type { AdminClient } from './client.js';
import { Badge, Button, Field, Loading, Notice, Panel, Select, TextInput, message, muted, row, useResource } from './ui.js';

interface EmailBranding {
  brandName: string;
  fromName: string;
  replyTo: string;
  subjectPrefix: string;
  accentColor: string;
  footerText: string;
  defaultTestRecipient: string;
}

interface EmailTemplateContent {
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

interface EmailTemplateItem {
  key: string;
  category: 'security' | 'onboarding' | 'ledger' | 'ops';
  categoryLabel: string;
  name: string;
  description: string;
  kind: 'verification' | 'notice' | 'report';
  toggleable: boolean;
  variables: Array<{ name: string; label: string; required?: boolean; sample: string }>;
  defaults: EmailTemplateContent;
  effective: EmailTemplateContent;
  customized: boolean;
}

interface EmailChannelSummary {
  name: string;
  host: string;
  port: number;
  from: string;
  to: string[];
  enabled: boolean;
  secure: boolean;
}

interface TemplatesPayload {
  branding: EmailBranding;
  defaultBranding: EmailBranding;
  channels: EmailChannelSummary[];
  templates: EmailTemplateItem[];
}

interface PreviewResponse {
  enabled: boolean;
  subject: string;
  text: string;
  html: string;
}

const ACCENT_PRESETS = [
  { label: '朱砂红', value: '#b63226' },
  { label: '黛蓝', value: '#2b6079' },
  { label: '墨褐', value: '#76531c' },
  { label: '墨绿', value: '#2f6b4f' },
] as const;

export function EmailTemplatesPanel({ client, role }: { client: AdminClient; role: string }) {
  const canEdit = role === 'owner';
  const payload = useResource(() => client.request<TemplatesPayload>('/email/templates'), []);
  const data = payload.data;

  const [branding, setBranding] = useState<EmailBranding | null>(null);
  const [brandingSaving, setBrandingSaving] = useState(false);
  const [brandingMsg, setBrandingMsg] = useState<{ tone: 'info' | 'bad'; text: string } | null>(null);

  const [selectedKey, setSelectedKey] = useState<string>('email_verify');
  const [draft, setDraft] = useState<EmailTemplateContent | null>(null);
  const [tplSaving, setTplSaving] = useState(false);
  const [tplMsg, setTplMsg] = useState<{ tone: 'info' | 'bad'; text: string } | null>(null);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewWidth, setPreviewWidth] = useState<'desktop' | 'mobile'>('desktop');

  const [testChannel, setTestChannel] = useState('');
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ tone: 'info' | 'bad'; text: string } | null>(null);

  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const currentTemplate = useMemo(
    () => data?.templates.find((item) => item.key === selectedKey) ?? data?.templates[0],
    [data, selectedKey],
  );

  useEffect(() => {
    if (!data) return;
    setBranding((prev) => prev ?? data.branding);
    setTestTo((prev) => prev || data.branding.defaultTestRecipient || data.channels[0]?.to?.[0] || '');
    setTestChannel((prev) => prev || data.channels.find((ch) => ch.enabled)?.name || data.channels[0]?.name || '');
  }, [data]);

  useEffect(() => {
    if (!currentTemplate) return;
    setDraft({ ...currentTemplate.effective });
    setTplMsg(null);
  }, [currentTemplate?.key, currentTemplate?.effective]);

  useEffect(() => {
    if (!currentTemplate || !draft || !branding) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void client.request<PreviewResponse>('/email/preview', {
        templateKey: currentTemplate.key,
        draft,
        branding,
      }).then((res) => {
        if (!cancelled) setPreview(res);
      }).catch(() => undefined);
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [client, currentTemplate?.key, draft, branding]);

  const groupedTemplates = useMemo(() => {
    const map = new Map<string, EmailTemplateItem[]>();
    for (const tpl of data?.templates ?? []) {
      const list = map.get(tpl.categoryLabel) ?? [];
      list.push(tpl);
      map.set(tpl.categoryLabel, list);
    }
    return [...map.entries()];
  }, [data]);

  const saveBranding = async () => {
    if (!branding) return;
    setBrandingSaving(true);
    setBrandingMsg(null);
    try {
      const res = await client.request<{ branding: EmailBranding }>('/email/branding', branding);
      setBranding(res.branding);
      if (res.branding.defaultTestRecipient && !testTo) setTestTo(res.branding.defaultTestRecipient);
      setBrandingMsg({ tone: 'info', text: '邮件外观与发信配置已保存。' });
      payload.reload();
    } catch (caught) {
      setBrandingMsg({ tone: 'bad', text: message(caught) });
    } finally {
      setBrandingSaving(false);
    }
  };

  const resetBranding = async () => {
    setBrandingSaving(true);
    setBrandingMsg(null);
    try {
      await client.send('DELETE', '/email/branding');
      if (data) setBranding({ ...data.defaultBranding });
      setBrandingMsg({ tone: 'info', text: '已恢复默认邮件外观配置。' });
      payload.reload();
    } catch (caught) {
      setBrandingMsg({ tone: 'bad', text: message(caught) });
    } finally {
      setBrandingSaving(false);
    }
  };

  const saveTemplate = async () => {
    if (!currentTemplate || !draft) return;
    setTplSaving(true);
    setTplMsg(null);
    try {
      const res = await client.request<{ preview: PreviewResponse }>(`/email/templates/${encodeURIComponent(currentTemplate.key)}`, draft);
      setPreview(res.preview);
      setTplMsg({ tone: 'info', text: `模板「${currentTemplate.name}」已保存。` });
      payload.reload();
    } catch (caught) {
      setTplMsg({ tone: 'bad', text: message(caught) });
    } finally {
      setTplSaving(false);
    }
  };

  const resetTemplate = async () => {
    if (!currentTemplate) return;
    setTplSaving(true);
    setTplMsg(null);
    try {
      await client.send('DELETE', `/email/templates/${encodeURIComponent(currentTemplate.key)}`);
      setDraft({ ...currentTemplate.defaults });
      setTplMsg({ tone: 'info', text: `模板「${currentTemplate.name}」已恢复内置默认值。` });
      payload.reload();
    } catch (caught) {
      setTplMsg({ tone: 'bad', text: message(caught) });
    } finally {
      setTplSaving(false);
    }
  };

  const sendTest = async () => {
    if (!currentTemplate || !draft) return;
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await client.request<{ ok: boolean; durationMs?: number; channelName?: string; to?: string; error?: string }>('/email/test', {
        to: testTo.trim(),
        templateKey: currentTemplate.key,
        channelName: testChannel || undefined,
        draftTemplate: draft,
        branding: branding ?? undefined,
      });
      if (res.ok) {
        setTestMsg({ tone: 'info', text: `测试邮件已通过「${res.channelName ?? 'SMTP'}」投递至 ${res.to}（耗时 ${res.durationMs ?? 0} ms）。` });
      } else {
        setTestMsg({ tone: 'bad', text: `发送失败（${res.durationMs ?? 0} ms）：${res.error ?? '未知原因'}` });
      }
    } catch (caught) {
      setTestMsg({ tone: 'bad', text: message(caught) });
    } finally {
      setTesting(false);
    }
  };

  const insertVariable = (varName: string) => {
    if (!draft || !canEdit) return;
    const token = `{{${varName}}}`;
    const el = bodyRef.current;
    if (el) {
      const start = el.selectionStart ?? draft.body.length;
      const end = el.selectionEnd ?? draft.body.length;
      const nextBody = `${draft.body.slice(0, start)}${token}${draft.body.slice(end)}`;
      setDraft({ ...draft, body: nextBody });
      window.requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else {
      setDraft({ ...draft, body: `${draft.body}${token}` });
    }
  };

  if (payload.loading && !data) return <Loading loading error={payload.error} />;
  if (payload.error && !data) return <Notice tone="bad">{payload.error}</Notice>;
  if (!data || !branding || !currentTemplate || !draft) return null;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Panel title="全局邮件外观与发信配置" note="修改后作用于全部系统邮件与实时预览；发件人显示名和回复地址会写入邮件头。">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
          <Field label="品牌名（眉标前缀）">
            <TextInput value={branding.brandName} disabled={!canEdit || brandingSaving}
              onChange={(e) => setBranding({ ...branding, brandName: e.target.value })} />
          </Field>
          <Field label="发件人显示名（From Name）">
            <TextInput value={branding.fromName} disabled={!canEdit || brandingSaving} placeholder="有本账本"
              onChange={(e) => setBranding({ ...branding, fromName: e.target.value })} />
          </Field>
          <Field label="回复地址（Reply-To，可选）">
            <TextInput value={branding.replyTo} disabled={!canEdit || brandingSaving} placeholder="support@example.com"
              onChange={(e) => setBranding({ ...branding, replyTo: e.target.value })} />
          </Field>
          <Field label="统一主题前缀（可选）">
            <TextInput value={branding.subjectPrefix} disabled={!canEdit || brandingSaving} placeholder="例如：[有本]"
              onChange={(e) => setBranding({ ...branding, subjectPrefix: e.target.value })} />
          </Field>
          <Field label="默认测试收件邮箱（可选）">
            <TextInput value={branding.defaultTestRecipient} disabled={!canEdit || brandingSaving} placeholder="admin@example.com"
              onChange={(e) => setBranding({ ...branding, defaultTestRecipient: e.target.value })} />
          </Field>
          <Field label="主色调（印章与分割线）">
            <div style={row}>
              <TextInput value={branding.accentColor} disabled={!canEdit || brandingSaving} style={{ width: 110, fontFamily: 'var(--font-mono)' }}
                onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })} />
              {ACCENT_PRESETS.map((preset) => (
                <button key={preset.value} type="button" disabled={!canEdit || brandingSaving} title={preset.label}
                  onClick={() => setBranding({ ...branding, accentColor: preset.value })}
                  style={{ width: 22, height: 22, borderRadius: 'var(--r-sm)', border: branding.accentColor === preset.value ? '2px solid var(--fg)' : '1px solid var(--border)', background: preset.value, cursor: 'pointer' }} />
              ))}
            </div>
          </Field>
        </div>
        <div style={{ marginTop: 12 }}>
          <Field label="统一页脚署名">
            <TextInput value={branding.footerText} disabled={!canEdit || brandingSaving} style={{ width: '100%' }}
              onChange={(e) => setBranding({ ...branding, footerText: e.target.value })} />
          </Field>
        </div>
        <div style={{ ...row, marginTop: 12 }}>
          <Button variant="primary" disabled={!canEdit || brandingSaving} onClick={() => { void saveBranding(); }}>
            {brandingSaving ? '保存中…' : '保存外观配置'}
          </Button>
          <Button disabled={!canEdit || brandingSaving} onClick={() => { void resetBranding(); }}>恢复默认外观</Button>
        </div>
        {brandingMsg ? <div style={{ marginTop: 10 }}><Notice tone={brandingMsg.tone}>{brandingMsg.text}</Notice></div> : null}
      </Panel>

      <Panel title="邮件模板编辑、预览与测试" note="点击左侧选择模板，右侧实时渲染「有本 · 大福帳」HTML 效果并支持发送测试邮件。">
        <div className="zc-admin-email-layout">
          <div className="zc-admin-email-list" role="tablist" aria-label="邮件模板目录">
            {groupedTemplates.map(([categoryLabel, items]) => (
              <div key={categoryLabel} className="zc-admin-email-group">
                <div className="zc-admin-email-group-title">{categoryLabel}</div>
                {items.map((item) => {
                  const active = item.key === currentTemplate.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`zc-admin-email-item${active ? ' is-active' : ''}`}
                      onClick={() => setSelectedKey(item.key)}
                    >
                      <span>{item.name}</span>
                      <span className="zc-admin-email-item-badges">
                        {item.toggleable && !item.effective.enabled ? <Badge tone="muted">已停用</Badge> : null}
                        {item.customized ? <Badge tone="ok">已自定义</Badge> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="zc-admin-email-editor">
            <div style={{ ...row, justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h3 style={{ margin: 0 }}>{currentTemplate.name} <code style={{ fontSize: 'var(--fs-meta)', fontWeight: 'var(--fw-regular)' }}>{currentTemplate.key}</code></h3>
                <p style={{ ...muted, marginTop: 4 }}>{currentTemplate.description}</p>
              </div>
              <div style={row}>
                {currentTemplate.toggleable ? (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input type="checkbox" checked={draft.enabled} disabled={!canEdit || tplSaving}
                      onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
                    启用此模板
                  </label>
                ) : <Badge tone="muted">系统必发</Badge>}
              </div>
            </div>

            {currentTemplate.variables.length > 0 ? (
              <div className="zc-admin-var-bar">
                <span style={muted}>可用变量（点击插入正文）：</span>
                {currentTemplate.variables.map((v) => (
                  <button key={v.name} type="button" className="zc-admin-var-chip" disabled={!canEdit}
                    title={`示例值：${v.sample}`} onClick={() => insertVariable(v.name)}>
                    <code>{`{{${v.name}}}`}</code> {v.label}{v.required ? ' *' : ''}
                  </button>
                ))}
              </div>
            ) : null}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
              <Field label="邮件主题">
                <TextInput value={draft.subject} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                  onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
              </Field>
              <Field label="邮件标题">
                <TextInput value={draft.title} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </Field>
              <Field label="眉标文案">
                <TextInput value={draft.badge} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                  onChange={(e) => setDraft({ ...draft, badge: e.target.value })} />
              </Field>
              <Field label="印章文字（2–4 字）">
                <TextInput value={draft.sealText} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                  onChange={(e) => setDraft({ ...draft, sealText: e.target.value })} />
              </Field>
            </div>

            <Field label={currentTemplate.kind === 'verification' ? '引导语' : currentTemplate.kind === 'report' ? '副标题（周期摘要）' : '正文内容'}>
              <textarea
                ref={bodyRef}
                className="zc-admin-textarea"
                rows={5}
                value={draft.body}
                disabled={!canEdit || tplSaving}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
            </Field>

            {currentTemplate.kind === 'verification' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <Field label="有效期 / 附加说明">
                  <TextInput value={draft.validityNote} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                    onChange={(e) => setDraft({ ...draft, validityNote: e.target.value })} />
                </Field>
                <Field label="安全提示">
                  <TextInput value={draft.safetyNote} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                    onChange={(e) => setDraft({ ...draft, safetyNote: e.target.value })} />
                </Field>
              </div>
            ) : null}

            <Field label="页脚说明">
              <TextInput value={draft.footerText} disabled={!canEdit || tplSaving} style={{ width: '100%' }}
                onChange={(e) => setDraft({ ...draft, footerText: e.target.value })} />
            </Field>

            <div style={row}>
              <Button variant="primary" disabled={!canEdit || tplSaving} onClick={() => { void saveTemplate(); }}>
                {tplSaving ? '保存中…' : '保存当前模板'}
              </Button>
              <Button disabled={!canEdit || tplSaving || !currentTemplate.customized} onClick={() => { void resetTemplate(); }}>
                恢复内置默认
              </Button>
            </div>
            {tplMsg ? <Notice tone={tplMsg.tone}>{tplMsg.text}</Notice> : null}

            <div className="zc-admin-email-testbar">
              <strong style={{ fontSize: 'var(--fs-caption)' }}>发送当前模板测试邮件</strong>
              <div style={{ ...row, marginTop: 8, alignItems: 'flex-end' }}>
                <Field label="SMTP 渠道">
                  <Select value={testChannel} disabled={!canEdit || testing || data.channels.length === 0}
                    onChange={(e) => setTestChannel(e.target.value)}>
                    {data.channels.length === 0
                      ? <option value="">尚未配置 SMTP 渠道</option>
                      : data.channels.map((ch) => (
                        <option key={ch.name} value={ch.name}>{ch.name}（{ch.host}:{ch.port}{ch.enabled ? '' : ' · 未启用'}）</option>
                      ))}
                  </Select>
                </Field>
                <Field label="测试收件邮箱">
                  <TextInput value={testTo} disabled={!canEdit || testing} placeholder="you@example.com"
                    onChange={(e) => setTestTo(e.target.value)} />
                </Field>
                <Button variant="primary" disabled={!canEdit || testing || !testTo.trim() || data.channels.length === 0}
                  onClick={() => { void sendTest(); }}>
                  {testing ? '发送中…' : '发送测试邮件'}
                </Button>
              </div>
              {testMsg ? <div style={{ marginTop: 8 }}><Notice tone={testMsg.tone}>{testMsg.text}</Notice></div> : null}
            </div>

            <div className="zc-admin-email-preview-wrap">
              <div style={{ ...row, justifyContent: 'space-between', marginBottom: 8 }}>
                <div>
                  <strong style={{ fontSize: 'var(--fs-caption)' }}>实时 HTML 预览</strong>
                  {preview ? <span style={{ ...muted, marginLeft: 10 }}>主题：{preview.subject}</span> : null}
                </div>
                <div style={row}>
                  <Button variant={previewWidth === 'desktop' ? 'primary' : 'default'} onClick={() => setPreviewWidth('desktop')}>桌面 600px</Button>
                  <Button variant={previewWidth === 'mobile' ? 'primary' : 'default'} onClick={() => setPreviewWidth('mobile')}>手机 375px</Button>
                </div>
              </div>
              <div className="zc-admin-email-preview-stage">
                <iframe
                  title={`预览 ${currentTemplate.name}`}
                  sandbox=""
                  srcDoc={preview?.html ?? ''}
                  className="zc-admin-email-preview-frame"
                  style={{ width: previewWidth === 'mobile' ? 375 : '100%' }}
                />
              </div>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
