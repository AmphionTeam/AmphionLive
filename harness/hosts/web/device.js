// /app/device/: approve a device-code login (POST /auth/device/code, harness/core/src/account.ts) with the signed-in
// account; mock_server.mjs and the account gateway point verification_uri here. The page follows the
// app's language (i18n.js: the switch kept in this browser, else English).
import {Auth} from './auth.js';
import {language, messages, translatePage} from './i18n.js';
import TEXT from './locales/device.js';

const t = messages(TEXT);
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
