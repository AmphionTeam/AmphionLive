// /app/device/: approve a Pi device-code login (AUTH-DESIGN.md 4.2) with the signed-in account. The page follows the
// app's language (i18n.js: the switch kept in this browser, else English).
import {Auth} from './auth.js';
import {language, messages, translatePage} from './i18n.js';

const t = messages({
  en: {
    pageTitle: 'Approve a device · AmphionLive-1.0',
    eyebrow: 'Device approval',
    title: 'Let Pi on your computer use your voice service?',
    codeMatch: "Check that this matches the code in your computer's terminal",
    codeEnter: "Enter the code shown in your computer's terminal",
    codeLabel: 'Code',
    ok: 'OK',
    client: 'Client',
    piClient: 'Pi · AmphionLive-1.0 plugin',
    account: 'Account',
    scope: 'Access',
    scopeValue: 'Voice conversations',
    validity: 'Valid for',
    validityValue: '30 days; you can revoke it at any time',
    approve: 'Approve',
    deny: 'Deny',
    denyNote: 'If you did not just start this on your own computer, click Deny.',
    signIn: 'Sign in to continue',
    signInNote: 'Sign in to your AmphionLive-1.0 account first to approve this computer.',
    openVoice: 'Open AmphionLive-1.0 voice',
    openVoiceNote: 'You can also talk to the assistant by voice on this device now.',
    approved: 'Approved',
    approvedText: 'Go back to the terminal on your computer: Pi finishes signing in within a few seconds. You can revoke it at any time under Settings → Authorized devices.',
    denied: 'Denied',
    deniedText: 'This computer will not be approved.',
    invalidCode: 'This code is invalid or has expired. Run /live login on your computer again and check the new code.',
    sessionExpired: 'Your sign-in has expired. Sign in again, then approve.',
    badFormat: 'The code is 8 letters or digits, for example WDJB-MJHT.',
    keyCannotApprove: 'Approving a computer needs an account sign-in (invite code or Feishu); an access key cannot approve it.',
    signedIn: 'Signed in',
  },
  'zh-CN': {
    pageTitle: '授权设备 · AmphionLive-1.0',
    eyebrow: '设备授权',
    title: '允许电脑上的 Pi 使用你的语音服务？',
    codeMatch: '请确认与电脑终端上显示的代码一致',
    codeEnter: '输入电脑终端上显示的代码',
    codeLabel: '代码',
    ok: '确定',
    client: '客户端',
    piClient: 'Pi · AmphionLive-1.0 插件',
    account: '账号',
    scope: '权限',
    scopeValue: '语音对话',
    validity: '有效期',
    validityValue: '30 天，可随时撤销',
    approve: '授权',
    deny: '拒绝',
    denyNote: '如果不是你本人刚刚在电脑上发起的请求，请点击拒绝。',
    signIn: '登录后继续',
    signInNote: '需要先登录你的 AmphionLive-1.0 账号，才能授权这台电脑。',
    openVoice: '打开 AmphionLive-1.0 语音',
    openVoiceNote: '授权完成后，也可以直接在这台设备上和助手语音对话。',
    approved: '已授权',
    approvedText: '回到电脑上的终端，Pi 会在几秒内自动完成登录。可以在「访问凭证」里随时撤销。',
    denied: '已拒绝',
    deniedText: '这台电脑不会获得授权。',
    invalidCode: '这个代码无效或已过期。请在电脑上重新执行 /live login，再核对新的代码。',
    sessionExpired: '登录已失效，请重新登录后再授权。',
    badFormat: '代码格式应为 8 位字母或数字，例如 WDJB-MJHT。',
    keyCannotApprove: '授权电脑需要登录账号（邀请码或飞书登录），访问密钥不能用于授权。',
    signedIn: '已登录',
  },
});
document.documentElement.lang = language;
document.title = t('pageTitle');
translatePage(t);

const $ = id => document.getElementById(id);
const auth = new Auth();
const params = new URLSearchParams(location.search);
const CODE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/;
let code = normalize(params.get('code') ?? params.get('user_code') ?? '');

function normalize(value) {
  const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : value.toUpperCase().trim();
}

function message(text, ok = false) {
  $('message').hidden = !text;
  $('message').textContent = text ?? '';
  $('message').style.color = ok ? 'var(--online)' : '';
}

function showCode() {
  const valid = CODE.test(code);
  $('userCode').textContent = valid ? code : '—';
  $('userCode').hidden = !valid;
  $('codeForm').hidden = valid;
  $('codeHint').textContent = t(valid ? 'codeMatch' : 'codeEnter');
  $('approve').disabled = !valid;
  $('deny').disabled = !valid;
}

function finish(title, text, ok) {
  $('title').textContent = title;
  $('actions').hidden = true;
  $('codeForm').hidden = true;
  $('doneActions').hidden = false;
  message(text, ok);
}

async function decide(approve) {
  $('approve').disabled = $('deny').disabled = true;
  message('');
  try {
    await auth.api('POST', '/auth/device/approve', {user_code: code, approve});
    if (approve) {
      finish(t('approved'), t('approvedText'), true);
      $('openVoiceNote').hidden = false;
    }
    else finish(t('denied'), t('deniedText'), true);
  } catch (error) {
    $('approve').disabled = $('deny').disabled = false;
    if (error.status === 404 || error.status === 400) message(t('invalidCode'));
    else if (error.status === 401) needLogin(t('sessionExpired'));
    else message(error.message);
  }
}

function needLogin(text) {
  $('actions').hidden = true;
  $('loginActions').hidden = false;
  $('loginLink').href = `../?return=device${CODE.test(code) ? `&code=${encodeURIComponent(code)}` : ''}`;
  if (text) message(text);
}

async function boot() {
  showCode();
  $('codeForm').addEventListener('submit', event => {
    event.preventDefault();
    code = normalize($('codeInput').value);
    if (!CODE.test(code)) return message(t('badFormat'));
    message('');
    showCode();
    lookup();
  });
  $('approve').addEventListener('click', () => decide(true));
  $('deny').addEventListener('click', () => decide(false));
  let mode = 'none';
  try {
    mode = await auth.restore();
  } catch (error) {
    message(error.message);
  }
  if (mode === 'none') return needLogin();
  if (mode === 'key') return needLogin(t('keyCannotApprove'));
  $('account').textContent = auth.displayName || t('signedIn');
  await lookup();
}

/** GET /auth/device?user_code=: the requesting client's name, and whether the code is still valid. */
async function lookup() {
  if (!CODE.test(code)) return;
  try {
    const info = await auth.api('GET', `/auth/device?user_code=${encodeURIComponent(code)}`);
    if (info.client_name) $('client').textContent = info.client_name === 'pi' ? t('piClient') : info.client_name;
  } catch (error) {
    if (error.status === 404 || error.status === 400) {
      message(t('invalidCode'));
      $('approve').disabled = $('deny').disabled = true;
    }
  }
}

boot();
