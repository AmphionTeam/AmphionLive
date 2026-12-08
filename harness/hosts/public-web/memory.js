/*
 * 我的记忆: the account's cross-session memories (gateway README「跨会话记忆」). Depends only on:
 *
 *   GET    /auth/memories        -> {ok, memories:[{id, text, created, source:"model"|"user", last_used}], limit,
 *                                    max_chars, prompt_budget_chars, prompt_max_items}   newest first
 *   POST   /auth/memories {text} -> {ok, memory, created:bool}   created:false = the same text exists already
 *                                    400 text_required | text_too_long
 *   DELETE /auth/memories/<id>   -> {ok}   404 not_found
 *   DELETE /auth/memories        -> {ok, deleted:n}
 *   (access token or personal key; the legacy shared token gets 403 memories_require_account)
 *
 * What the page says has to be true: memories reach the model only in delegation mode, only the newest notes that
 * fit the prompt budget are carried into a conversation (marked here with the gateway's own rule), and the model's
 * memory tool is unreliable, so adding by hand is the main path.
 */
import {h} from './admin.js';
import {messages} from './i18n.js';
import TEXT from './locales/memory.js';

const t = messages(TEXT);

/**
 * Notes are saved as sentences, the way the model saves its own ("我喜欢用 TypeScript。"). With the real model a note
 * ending in 。 was used in the answer, the same note without it was not (2026-10-22, 3 + 3 identical runs).
 */
export function asSentence(text) {
  const note = text.trim();
  if (/[。！？.!?；;…)）」』"'》]$/.test(note)) return note;
  return /[\x21-\x7e]$/.test(note) ? `${note}.` : `${note}。`; // an English note ends like English
}

/** The gateway's selection (auth_store.memories_for_prompt): newest first, stop at the item cap or char budget. */
export function inPrompt(memories, budget = 1200, items = 30) {
  const chosen = new Set();
  let used = 0;
  for (const m of memories) {
    const cost = String(m.text).split(/\s+/).filter(Boolean).join(' ').length + 3;
    if (used + cost > budget || chosen.size >= items) break;
    chosen.add(m.id);
    used += cost;
  }
  return chosen;
}

function date(seconds) {
  const d = new Date((Number(seconds) || 0) * 1000);
  if (!Number.isFinite(d.getTime()) || !seconds) return '';
  const pad = n => String(n).padStart(2, '0');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${sameYear ? '' : `${d.getFullYear()}-`}${d.getMonth() + 1}-${pad(d.getDate())}`;
}

export class MemoryView {
  /** ui: {toast(text), confirm({title, body, action, danger}) -> Promise<bool>} */
  constructor(root, auth, ui) {
    this.root = root;
    this.auth = auth;
    this.ui = ui;
    this.memories = [];
    this.meta = {limit: 200, max_chars: 500, prompt_budget_chars: 1200, prompt_max_items: 30};
  }

  /** 200 -> the feature exists for this account; 404 (no API) or 403 (legacy token) -> hide the entry. */
  async available() {
    if (this.auth.mode === 'none') return false;
    try {
      await this.load();
      return true;
    } catch {
      return false;
    }
  }

  async load() {
    const data = await this.auth.api('GET', '/auth/memories');
    this.memories = Array.isArray(data.memories) ? data.memories : [];
    for (const k of Object.keys(this.meta)) if (Number.isFinite(data[k])) this.meta[k] = data[k];
    return this.memories;
  }

  async open() {
    this.render(true);
    try {
      await this.load();
      this.render();
    } catch (error) {
      this.root.replaceChildren(h('div.notice', {'data-level': 'error'}, error.message));
    }
  }

  render(loading = false) {
    const {max_chars: max, prompt_max_items: items, prompt_budget_chars: budget, limit} = this.meta;
    const input = h('textarea.input.textarea.memory-input', {rows: 3, maxlength: max,
      placeholder: t('placeholder')});
    const count = h('span.note.mono', `0/${max}`);
    input.addEventListener('input', () => {
      count.textContent = `${input.value.trim().length}/${max}`;
    });
    const add = h('button.btn.btn-primary.btn-52', {type: 'submit'}, t('add'));
    const form = h('form.card.stack-12', {autocomplete: 'off', onsubmit: async event => {
      event.preventDefault();
      const raw = input.value.trim();
      if (!raw) return this.ui.toast(t('writeFirst'));
      const text = raw.length < max ? asSentence(raw) : raw;
      add.disabled = true;
      try {
        const data = await this.auth.api('POST', '/auth/memories', {text});
        input.value = '';
        count.textContent = `0/${max}`;
        this.ui.toast(data.created === false ? t('duplicate') : t('added'));
        await this.load();
        this.render();
      } catch (error) {
        this.ui.toast(error.code === 'text_too_long' ? t('tooLong', {max}) : error.message);
      } finally {
        add.disabled = false;
      }
    }},
    h('div.label', t('formLabel')),
    input,
    h('div.row-10.space', h('span.note', t('formHint')), count),
    add);

    const carried = inPrompt(this.memories, budget, items);
    const list = h('div.list');
    if (loading) list.append(h('div.item', h('div.item-sub', t('loading'))));
    for (const m of this.memories) {
      const tags = [m.source === 'model' ? t('byModel') : t('byHand'), date(m.created)].filter(Boolean).join(' · ');
      list.append(h('div.item.memory-item',
        h('div.item-text',
          h('div.memory-text', m.text),
          h('div.item-sub', tags, carried.has(m.id) ? h('span.carried', t('carried')) : null)),
        h('button.pill-btn', {type: 'button', 'aria-label': t('deleteLabel'), onclick: async () => {
          if (!await this.ui.confirm({title: t('deleteTitle'), body: m.text, action: t('delete'), danger: true})) return;
          try {
            await this.auth.api('DELETE', `/auth/memories/${encodeURIComponent(m.id)}`);
            this.ui.toast(t('deleted'));
          } catch (error) {
            this.ui.toast(error.status === 404 ? t('gone') : error.message);
          }
          await this.load().catch(() => undefined);
          this.render();
        }}, t('delete'))));
    }
    const empty = !loading && !this.memories.length;
    const parts = [
      h('div.card.stack-8.memory-note',
        h('div.item-title', t('noteTitle')),
        h('p.body-14', t('noteBody', {items, budget}))),
      form,
    ];
    if (empty) {
      parts.push(h('div.card.stack-8',
        h('div.item-title', t('emptyTitle')),
        h('p.body-14', t('emptyBody')),
        h('p.note', t('emptyNote'))));
    } else if (!loading) {
      const over = this.memories.length - carried.size;
      parts.push(h('div.row-10.space', h('div.label', t('total', {count: this.memories.length, limit})),
        over > 0 ? h('span.note', t('notCarried', {count: over})) : null), list,
      h('button.btn.btn-danger-text.btn-48', {type: 'button', onclick: async () => {
        if (!await this.ui.confirm({title: t('clearTitle', {count: this.memories.length}),
          body: t('clearBody'), action: t('clearAction'), danger: true})) return;
        try {
          const data = await this.auth.api('DELETE', '/auth/memories');
          this.ui.toast(t('cleared', {count: data.deleted ?? ''}));
        } catch (error) {
          this.ui.toast(error.message);
        }
        await this.load().catch(() => undefined);
        this.render();
      }}, t('clearButton')));
    } else parts.push(list);
    this.root.replaceChildren(...parts);
  }
}
