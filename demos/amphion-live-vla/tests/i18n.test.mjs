import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseLanguage, translate } from '../assets/i18n.mjs';

test('Chinese is the default; explicit and remembered choices use supported languages only', () => {
  assert.equal(chooseLanguage(null, null), 'zh');
  assert.equal(chooseLanguage(null, 'en'), 'en');
  assert.equal(chooseLanguage('zh', 'en'), 'zh');
  assert.equal(chooseLanguage('invalid', 'en'), 'en');
  assert.equal(chooseLanguage('invalid', 'invalid'), 'zh');
});

test('English covers page copy and accessibility labels without changing Chinese source', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const text = [...html.matchAll(/>([^<>]+)</g)].map(m => m[1]);
  const attributes = [...html.matchAll(/(?:aria-label|title|alt|content)="([^"]+)"/g)].map(m => m[1]);
  for (const source of [...text, ...attributes]) {
    if (!/[\u4e00-\u9fff]/u.test(source) || source === '中文') continue;
    assert.equal(translate(source, 'zh'), source);
    assert.doesNotMatch(translate(source, 'en'), /[\u4e00-\u9fff]/u, `Untranslated: ${source}`);
  }
});

test('Dynamic frames, prompts and errors translate while recorded English instructions stay exact', () => {
  assert.equal(translate('4 / 17 帧', 'en'), '4 / 17 frames');
  assert.equal(translate('打开中间抽屉：历史记录第 14 帧', 'en'), 'Open the middle drawer: recorded frame 14');
  assert.doesNotMatch(translate('说出 “Where is the bowl now?”。模型读取提问对应的真实视觉快照，回答原文与快照一起显示。', 'en'), /[\u4e00-\u9fff]/u);
  assert.doesNotMatch(translate('操作记录加载失败：任务录音与操作任务不匹配。请通过本地 HTTP 服务打开，不要直接双击 HTML。', 'en'), /[\u4e00-\u9fff]/u);
  for (const language of ['zh', 'en']) assert.equal(translate('Open the top drawer and put the bowl inside.', language), 'Open the top drawer and put the bowl inside.');
});
