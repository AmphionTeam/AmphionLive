// /app/device/: approve a Pi device-code login (AUTH-DESIGN.md 4.2) with the signed-in account.
import {Auth} from './auth.js';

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
  $('codeHint').textContent = valid ? '请确认与电脑终端上显示的代码一致' : '输入电脑终端上显示的代码';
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
      finish('已授权', '回到电脑上的终端，Pi 会在几秒内自动完成登录。可以在「访问凭证」里随时撤销。', true);
      $('openVoiceNote').hidden = false;
    }
    else finish('已拒绝', '这台电脑不会获得授权。', true);
  } catch (error) {
    $('approve').disabled = $('deny').disabled = false;
    if (error.status === 404 || error.status === 400) message('这个代码无效或已过期。请在电脑上重新执行 /live login，再核对新的代码。');
    else if (error.status === 401) needLogin('登录已失效，请重新登录后再授权。');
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
    if (!CODE.test(code)) return message('代码格式应为 8 位字母或数字，例如 WDJB-MJHT。');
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
  if (mode === 'key') return needLogin('授权电脑需要登录账号（邀请码或飞书登录），访问密钥不能用于授权。');
  $('account').textContent = auth.displayName || '已登录';
  await lookup();
}

/** GET /auth/device?user_code=: the requesting client's name, and whether the code is still valid. */
async function lookup() {
  if (!CODE.test(code)) return;
  try {
    const info = await auth.api('GET', `/auth/device?user_code=${encodeURIComponent(code)}`);
    if (info.client_name) $('client').textContent = info.client_name === 'pi' ? 'Pi · AmphionLive-1.0 插件' : info.client_name;
  } catch (error) {
    if (error.status === 404 || error.status === 400) {
      message('这个代码无效或已过期。请在电脑上重新执行 /live login，再核对新的代码。');
      $('approve').disabled = $('deny').disabled = true;
    }
  }
}

boot();
