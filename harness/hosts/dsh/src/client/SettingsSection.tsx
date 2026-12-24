/**
 * Native DSH Settings section for AmphionLive voice model selection, endpoint
 * configuration, and AmphionLive-1.0 (FourHz) API key / account activation.
 */
import {useCallback, useEffect, useState, type FormEvent, type ReactElement} from 'react';
import type {
  AmphionLiveConfigPatch,
  AmphionLiveConfigSnapshot,
  AmphionLiveProbeResult,
  AmphionLiveVoicePresetId,
} from '../voice-protocol.js';
import type {VoiceRemote} from './contracts.js';

export interface AmphionLiveSettingsProps {
  remote?: VoiceRemote;
  t: (key: string, params?: Record<string, unknown>) => string;
}

const PRESET_IDS: readonly Exclude<AmphionLiveVoicePresetId, 'custom'>[] = [
  'amphionlive',
  'codex',
  'amphionlive-local',
  'openai',
  'qwen',
  'azure',
];

const AMPHIONLIVE_HOSTED_WS = 'wss://live.fourhz.ai/api/preview/voice';
const AMPHIONLIVE_LOCAL_WS = 'ws://127.0.0.1:8765';
const QWEN_WS = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';

interface FormState {
  preset: AmphionLiveVoicePresetId;
  provider: string;
  websocketUrl: string;
  baseUrl: string;
  model: string;
  voice: string;
  promptLanguage: string;
  protocol: string;
  transport: string;
  apiKey: string;
  clearApiKey: boolean;
}

function formFromSnapshot(snapshot: AmphionLiveConfigSnapshot): FormState {
  return {
    preset: snapshot.preset,
    provider: snapshot.provider,
    websocketUrl: snapshot.websocketUrl ?? '',
    baseUrl: snapshot.baseUrl ?? '',
    model: snapshot.model ?? '',
    voice: snapshot.voice ?? '',
    promptLanguage: snapshot.promptLanguage ?? '',
    protocol: snapshot.protocol ?? '',
    transport: snapshot.transport ?? '',
    apiKey: '',
    clearApiKey: false,
  };
}

function applyPresetDefaults(
  current: FormState,
  preset: Exclude<AmphionLiveVoicePresetId, 'custom'>
): FormState {
  switch (preset) {
    case 'codex':
      return {
        ...current,
        preset,
        provider: 'codex',
        websocketUrl: '',
        baseUrl: '',
        model: '',
        protocol: '',
        transport: '',
        promptLanguage: '',
      };
    case 'amphionlive':
      return {
        ...current,
        preset,
        provider: 'amphionlive-1',
        websocketUrl: AMPHIONLIVE_HOSTED_WS,
        baseUrl: '',
        model: '',
        protocol: '',
        transport: '',
      };
    case 'amphionlive-local':
      return {
        ...current,
        preset,
        provider: 'amphionlive-1',
        websocketUrl: AMPHIONLIVE_LOCAL_WS,
        baseUrl: '',
        model: '',
        protocol: '',
        transport: '',
      };
    case 'openai':
      return {
        ...current,
        preset,
        provider: 'openai-realtime',
        protocol: 'openai-realtime',
        transport: 'webrtc',
        websocketUrl: '',
        promptLanguage: '',
      };
    case 'qwen':
      return {
        ...current,
        preset,
        provider: 'openai-realtime',
        protocol: 'qwen-audio-realtime',
        transport: 'websocket',
        websocketUrl: QWEN_WS,
        baseUrl: '',
        promptLanguage: '',
      };
    case 'azure':
      return {
        ...current,
        preset,
        provider: 'openai-realtime',
        protocol: 'azure-openai-realtime',
        transport: 'websocket',
        promptLanguage: '',
      };
  }
}

export function AmphionLiveSettingsSection({remote, t}: AmphionLiveSettingsProps): ReactElement {
  const [snapshot, setSnapshot] = useState<AmphionLiveConfigSnapshot | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [probing, setProbing] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [notice, setNotice] = useState<{tone: 'ok' | 'warn' | 'error'; text: string} | null>(null);
  const [probe, setProbe] = useState<AmphionLiveProbeResult | null>(null);

  const load = useCallback(async () => {
    if (!remote?.getConfig) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const reply = await remote.getConfig();
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setSnapshot(reply.value);
        setForm(formFromSnapshot(reply.value));
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    } finally {
      setLoading(false);
    }
  }, [remote]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!remote?.getConfig) {
    return (
      <section className="amphionlive-settings">
        <div className="amphionlive-settings-header">
          <h2 className="amphionlive-settings-title">{t('settings.title')}</h2>
          <p className="amphionlive-settings-subtitle">{t('settings.unavailable')}</p>
        </div>
      </section>
    );
  }

  if (loading || !snapshot || !form) {
    return (
      <section className="amphionlive-settings">
        <div className="amphionlive-settings-header">
          <h2 className="amphionlive-settings-title">{t('settings.title')}</h2>
          <p className="amphionlive-settings-subtitle">{t('settings.loading')}</p>
        </div>
      </section>
    );
  }

  const isAmphionLive = form.provider === 'amphionlive-1' || form.provider === 'amphionlive-1-qa';
  const isCodex = form.provider === 'codex';
  const isRealtimeApi = !isAmphionLive && !isCodex;
  const locked = snapshot.voiceActive;

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!remote.saveConfig || locked) return;
    setSaving(true);
    setNotice(null);
    setProbe(null);
    try {
      const patch: AmphionLiveConfigPatch = isCodex
        ? {preset: 'codex'}
        : {
            preset: form.preset === 'custom' ? undefined : form.preset,
            provider: form.provider,
            websocketUrl: form.websocketUrl.trim() || null,
            baseUrl: isRealtimeApi ? form.baseUrl.trim() || null : null,
            model: isRealtimeApi ? form.model.trim() || null : null,
            voice: form.voice.trim() || null,
            promptLanguage: isAmphionLive ? form.promptLanguage.trim() || null : null,
            protocol: isRealtimeApi ? form.protocol.trim() || null : null,
            transport: isRealtimeApi ? form.transport.trim() || null : null,
            ...(form.clearApiKey
              ? {apiKey: null}
              : form.apiKey.trim()
                ? {apiKey: form.apiKey.trim()}
                : {}),
          };
      const reply = await remote.saveConfig(patch);
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setSnapshot(reply.value);
        setForm(formFromSnapshot(reply.value));
        setNotice({tone: 'ok', text: t('settings.saved')});
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    } finally {
      setSaving(false);
    }
  };

  const handleRedeemInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!remote.redeemInvite || locked || !inviteCode.trim()) return;
    setRedeeming(true);
    setNotice(null);
    setProbe(null);
    try {
      const reply = await remote.redeemInvite({
        code: inviteCode.trim(),
        ...(displayName.trim() ? {displayName: displayName.trim()} : {}),
        websocketUrl: form.websocketUrl.trim() || snapshot.hostedWebsocketUrl,
      });
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setSnapshot(reply.value.config);
        setForm(formFromSnapshot(reply.value.config));
        setInviteCode('');
        setNotice({
          tone: 'ok',
          text: t('settings.redeemSuccess', {
            server: reply.value.server,
            name: reply.value.displayName,
          }),
        });
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    } finally {
      setRedeeming(false);
    }
  };

  const handleLogin = async () => {
    if (!remote.startLogin) return;
    setNotice(null);
    try {
      const reply = await remote.startLogin();
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setSnapshot(prev =>
          prev ? {...prev, loginPending: {code: reply.value.code, url: reply.value.url}} : prev
        );
        setNotice({
          tone: 'ok',
          text: t('settings.loginPending', {code: reply.value.code}),
        });
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    }
  };

  const handleLogout = async () => {
    if (!remote.logout) return;
    setNotice(null);
    try {
      const reply = await remote.logout();
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setSnapshot(reply.value);
        setForm(formFromSnapshot(reply.value));
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    }
  };

  const handleProbe = async () => {
    if (!remote.probeServer) return;
    setProbing(true);
    setProbe(null);
    try {
      const reply = await remote.probeServer();
      if (!reply.ok) {
        setNotice({tone: 'error', text: reply.error.message});
      } else {
        setProbe(reply.value);
      }
    } catch (error) {
      setNotice({tone: 'error', text: error instanceof Error ? error.message : String(error)});
    } finally {
      setProbing(false);
    }
  };

  const authStatusText = snapshot.hasApiKey
    ? t('settings.authStatus.key', {env: snapshot.apiKeyEnv})
    : snapshot.account
      ? t('settings.authStatus.account', {
          server: snapshot.account.server,
          name: snapshot.account.displayName ?? '—',
        })
      : t('settings.authStatus.none');

  return (
    <section className="amphionlive-settings" data-amphionlive-settings>
      <div className="amphionlive-settings-header">
        <h2 className="amphionlive-settings-title">{t('settings.title')}</h2>
        <p className="amphionlive-settings-subtitle">{t('settings.subtitle')}</p>
      </div>

      {locked && (
        <div className="amphionlive-banner amphionlive-banner-warn" role="status">
          {t('settings.voiceActiveWarning')}
        </div>
      )}

      {snapshot.configError && (
        <div className="amphionlive-banner amphionlive-banner-warn" role="status">
          {/frontend\.provider must be one of/.test(snapshot.configError)
            ? t('settings.providerInvalid')
            : t('settings.configInvalid', {error: snapshot.configError})}
        </div>
      )}

      {notice && (
        <div className={`amphionlive-banner amphionlive-banner-${notice.tone}`} role="status">
          {notice.text}
        </div>
      )}

      <div className="amphionlive-settings-card">
        <h3 className="amphionlive-settings-card-title">{t('settings.presetsTitle')}</h3>
        <div
          className="amphionlive-preset-grid"
          role="radiogroup"
          aria-label={t('settings.presetsTitle')}
        >
          {PRESET_IDS.map(presetId => (
            <button
              key={presetId}
              type="button"
              role="radio"
              aria-checked={form.preset === presetId}
              data-preset={presetId}
              data-selected={form.preset === presetId}
              className="amphionlive-preset-btn"
              disabled={locked || saving}
              onClick={() => {
                setForm(prev => (prev ? applyPresetDefaults(prev, presetId) : prev));
                setNotice(null);
                setProbe(null);
              }}
            >
              <span className="amphionlive-preset-name">
                {t(`settings.preset.${presetId}.label`)}
              </span>
              <span className="amphionlive-preset-desc">
                {t(`settings.preset.${presetId}.desc`)}
              </span>
            </button>
          ))}
        </div>
      </div>

      <form className="amphionlive-settings-card" onSubmit={handleSave}>
        <h3 className="amphionlive-settings-card-title">{t('settings.connectionTitle')}</h3>

        {isCodex ? (
          <p className="amphionlive-muted">{t('settings.codexHint')}</p>
        ) : (
          <div className="amphionlive-field-grid">
            <div className="amphionlive-field amphionlive-field-full">
              <label htmlFor="amphionlive-ws-url">{t('settings.field.websocketUrl')}</label>
              <input
                id="amphionlive-ws-url"
                className="amphionlive-input"
                type="text"
                value={form.websocketUrl}
                disabled={locked || saving}
                placeholder={isAmphionLive ? AMPHIONLIVE_HOSTED_WS : 'wss://…'}
                onChange={e => setForm({...form, websocketUrl: e.target.value})}
              />
            </div>

            {isRealtimeApi && (
              <>
                <div className="amphionlive-field">
                  <label htmlFor="amphionlive-model">{t('settings.field.model')}</label>
                  <input
                    id="amphionlive-model"
                    className="amphionlive-input"
                    type="text"
                    value={form.model}
                    disabled={locked || saving}
                    placeholder="gpt-realtime / qwen-audio-3.1-realtime-plus"
                    onChange={e => setForm({...form, model: e.target.value})}
                  />
                </div>
                <div className="amphionlive-field">
                  <label htmlFor="amphionlive-protocol">{t('settings.field.protocol')}</label>
                  <select
                    id="amphionlive-protocol"
                    className="amphionlive-select"
                    value={form.protocol || 'openai-realtime'}
                    disabled={locked || saving}
                    onChange={e => setForm({...form, protocol: e.target.value})}
                  >
                    <option value="openai-realtime">openai-realtime</option>
                    <option value="qwen-audio-realtime">qwen-audio-realtime</option>
                    <option value="azure-openai-realtime">azure-openai-realtime</option>
                  </select>
                </div>
                <div className="amphionlive-field">
                  <label htmlFor="amphionlive-transport">{t('settings.field.transport')}</label>
                  <select
                    id="amphionlive-transport"
                    className="amphionlive-select"
                    value={form.transport || 'webrtc'}
                    disabled={locked || saving}
                    onChange={e => setForm({...form, transport: e.target.value})}
                  >
                    <option value="webrtc">webrtc</option>
                    <option value="websocket">websocket</option>
                  </select>
                </div>
                <div className="amphionlive-field">
                  <label htmlFor="amphionlive-base-url">{t('settings.field.baseUrl')}</label>
                  <input
                    id="amphionlive-base-url"
                    className="amphionlive-input"
                    type="text"
                    value={form.baseUrl}
                    disabled={locked || saving}
                    placeholder="https://api.openai.com/v1"
                    onChange={e => setForm({...form, baseUrl: e.target.value})}
                  />
                </div>
              </>
            )}

            <div className="amphionlive-field">
              <label htmlFor="amphionlive-voice">{t('settings.field.voice')}</label>
              {isAmphionLive ? (
                <select
                  id="amphionlive-voice"
                  className="amphionlive-select"
                  value={form.voice}
                  disabled={locked || saving}
                  onChange={e => setForm({...form, voice: e.target.value})}
                >
                  <option value="">{t('settings.field.voiceDefault')}</option>
                  {snapshot.voices.map(voice => (
                    <option key={voice} value={voice}>
                      {voice}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="amphionlive-voice"
                  className="amphionlive-input"
                  type="text"
                  value={form.voice}
                  disabled={locked || saving}
                  placeholder={t('settings.field.voiceDefault')}
                  onChange={e => setForm({...form, voice: e.target.value})}
                />
              )}
            </div>

            {isAmphionLive && (
              <div className="amphionlive-field">
                <label htmlFor="amphionlive-prompt-lang">
                  {t('settings.field.promptLanguage')}
                </label>
                <select
                  id="amphionlive-prompt-lang"
                  className="amphionlive-select"
                  value={form.promptLanguage}
                  disabled={locked || saving}
                  onChange={e => setForm({...form, promptLanguage: e.target.value})}
                >
                  <option value="">{t('settings.field.promptLanguageAuto')}</option>
                  <option value="zh">{t('settings.field.chinese')}</option>
                  <option value="en">{t('settings.field.english')}</option>
                </select>
              </div>
            )}

            <div className="amphionlive-field amphionlive-field-full">
              <div className="amphionlive-row">
                <label htmlFor="amphionlive-api-key">{t('settings.field.apiKey')}</label>
                <span className="amphionlive-muted">
                  {snapshot.hasApiKey
                    ? t('settings.field.apiKeySet', {env: snapshot.apiKeyEnv})
                    : t('settings.field.apiKeyMissing', {env: snapshot.apiKeyEnv})}
                </span>
              </div>
              <input
                id="amphionlive-api-key"
                className="amphionlive-input"
                type="password"
                autoComplete="off"
                value={form.apiKey}
                disabled={locked || saving}
                placeholder={t('settings.field.apiKeyPlaceholder')}
                onChange={e => setForm({...form, apiKey: e.target.value, clearApiKey: false})}
              />
              {snapshot.hasApiKey && (
                <label className="amphionlive-muted">
                  <input
                    type="checkbox"
                    checked={form.clearApiKey}
                    disabled={locked || saving}
                    onChange={e => setForm({...form, clearApiKey: e.target.checked, apiKey: ''})}
                  />{' '}
                  {t('settings.field.clearKey')}
                </label>
              )}
            </div>
          </div>
        )}

        <div className="amphionlive-row">
          <div className="amphionlive-actions">
            <button
              type="submit"
              className="amphionlive-btn amphionlive-btn-primary"
              disabled={locked || saving}
            >
              {saving ? t('settings.saving') : t('settings.saveBtn')}
            </button>
            {remote.probeServer && (
              <button
                type="button"
                className="amphionlive-btn"
                disabled={probing}
                onClick={() => void handleProbe()}
              >
                {probing ? t('settings.testing') : t('settings.testBtn')}
              </button>
            )}
          </div>
          <span className="amphionlive-muted">
            {t('settings.configPath', {path: snapshot.configPath})}
          </span>
        </div>

        {probe && (
          <div
            className={`amphionlive-banner amphionlive-banner-${
              probe.status === 'ready' ? 'ok' : probe.status === 'unauthorized' ? 'warn' : 'error'
            }`}
            role="status"
          >
            {probe.detail} ({probe.latencyMs} ms)
          </div>
        )}
      </form>

      {isAmphionLive && (
        <form className="amphionlive-settings-card" onSubmit={handleRedeemInvite}>
          <div className="amphionlive-row">
            <h3 className="amphionlive-settings-card-title">{t('settings.hostedTitle')}</h3>
            <a
              className="amphionlive-link"
              href={snapshot.hostedAppUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t('settings.openPortal')}
            </a>
          </div>
          <p className="amphionlive-muted">{t('settings.hostedDesc')}</p>
          <div className="amphionlive-muted">{authStatusText}</div>

          {snapshot.loginPending && (
            <div className="amphionlive-banner amphionlive-banner-ok" role="status">
              {t('settings.loginPending', {code: snapshot.loginPending.code})}
            </div>
          )}

          <div className="amphionlive-field-grid">
            <div className="amphionlive-field">
              <label htmlFor="amphionlive-invite-code">{t('settings.inviteCode')}</label>
              <input
                id="amphionlive-invite-code"
                className="amphionlive-input"
                type="text"
                autoComplete="off"
                value={inviteCode}
                disabled={locked || redeeming}
                placeholder={t('settings.inviteCodePlaceholder')}
                onChange={e => setInviteCode(e.target.value)}
              />
            </div>
            <div className="amphionlive-field">
              <label htmlFor="amphionlive-display-name">{t('settings.displayName')}</label>
              <input
                id="amphionlive-display-name"
                className="amphionlive-input"
                type="text"
                value={displayName}
                disabled={locked || redeeming}
                placeholder={t('settings.displayNamePlaceholder')}
                onChange={e => setDisplayName(e.target.value)}
              />
            </div>
          </div>

          <div className="amphionlive-actions">
            {remote.redeemInvite && (
              <button
                type="submit"
                className="amphionlive-btn amphionlive-btn-primary"
                disabled={locked || redeeming || !inviteCode.trim()}
              >
                {redeeming ? t('settings.redeeming') : t('settings.redeemBtn')}
              </button>
            )}
            {remote.startLogin && (
              <button
                type="button"
                className="amphionlive-btn"
                disabled={Boolean(snapshot.loginPending)}
                onClick={() => void handleLogin()}
              >
                {t('settings.loginBtn')}
              </button>
            )}
            {snapshot.account && remote.logout && (
              <button type="button" className="amphionlive-btn" onClick={() => void handleLogout()}>
                {t('settings.logoutBtn')}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
