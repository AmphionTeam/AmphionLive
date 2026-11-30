/*
 * 管理控制台 design framework: the building blocks every admin page is made of (styles in admin.css).
 *
 * Pages compose these instead of hand-building markup, so headers, numbers, states, tables, filters and
 * confirmations read the same on every page:
 *
 *   pageHeader({title, description?, actions?, meta?})            compact one-line page header (no hero titles)
 *   statGrid(items)                                               KPI row: [{label, value, unit?, state?, hint?, trend?, spark?, onClick?}]
 *                                                                 (spark: a node, e.g. admin-charts.js sparkline(), beside the number)
 *   statusBadge(state, text)                                      state in text + icon, never colour alone
 *   meter({value, max, label?, state?})                           a real ratio as a bar (role=meter); nothing when max is unknown
 *   card({title?, actions?, body, footer?, dense?})
 *   dataTable({columns, rows, rowKey, loading?, error?, empty?, onRowClick?, selectedKey?}) -> el (el.update(patch))
 *   filterBar({search?, filters?, actions?})
 *   pagination({total, offset, limit, onChange})
 *   descriptionList(rows)                                         [[label, value], ...]; null rows are skipped
 *   emptyState / errorState({title, body?, action?})
 *   confirmDialog({title, body, diff?, confirmText, danger?})     -> Promise<boolean>
 *   tabs({items, active, onChange})                               -> el (el.setActive(key))
 *   adminLayout({groups, active, onSelect, onBack?})              side nav; a segmented strip on narrow screens
 *   updatedAt(date, {stale?})                                     「更新于 hh:mm:ss」, with a stale warning
 *
 * States: 'ok' | 'warn' | 'error' | 'idle' | 'unknown'. Text is always built with text nodes (h()), never HTML.
 */
import {icon} from './ui-icons.js';

/** h('div.class', {attr}, ...children): small DOM builder; text children are text nodes, never HTML. */
export function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = undefined;
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    // The page's CSP (style-src 'self', nginx-https.conf) drops style *attributes*; CSSOM writes are allowed.
    else if (k === 'style') el.style.cssText = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export const STATES = ['ok', 'warn', 'error', 'idle', 'unknown'];
const STATE_ICONS = {ok: 'circle-check', warn: 'triangle-alert', error: 'circle-x', idle: 'circle-minus', unknown: 'circle-help'};
const normal = state => (STATES.includes(state) ? state : 'unknown');
const blank = v => v === undefined || v === null || v === '';

/** A state as an icon plus words. */
export function statusBadge(state, text) {
  const s = normal(state);
  return h('span.adm-badge', {'data-state': s}, icon(STATE_ICONS[s]), h('span', text));
}

/** The state's icon alone, for places that already say the state in words next to it. */
export const stateIcon = state => h('span.adm-state-icon', {'data-state': normal(state), 'aria-hidden': 'true'},
  icon(STATE_ICONS[normal(state)]));

/** Compact page header: title and a one-line description on the left, meta and actions on the right. */
export function pageHeader({title, description, actions = [], meta} = {}) {
  return h('header.adm-page-head',
    h('div.adm-page-title',
      h('h1.console-title', title),
      description ? h('p.adm-page-desc.console-desc', {title: description}, description) : null),
    (meta || actions?.length) ? h('div.adm-page-tools', meta ?? null, ...(actions ?? [])) : null);
}

/** 「更新于 hh:mm:ss」; stale: the last read failed, so what is on screen may be old. */
export function updatedAt(date, {stale = false} = {}) {
  if (!date) return h('span.adm-updated', '尚未读取');
  const d = date instanceof Date ? date : new Date(date);
  const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  return stale ? h('span.adm-updated', {'data-stale': 'true'}, icon('triangle-alert'), `数据停留在 ${t}，最近一次刷新失败`)
    : h('span.adm-updated', `更新于 ${t}`);
}

/** KPI row. value '—' when unknown; state colours the value and adds an icon; onClick makes the tile a link. */
export function statGrid(items) {
  return h('div.adm-stats', {role: 'list'}, items.filter(Boolean).map(item => {
    const state = item.state ? normal(item.state) : undefined;
    const body = [
      h('span.adm-stat-label', item.label, state && state !== 'ok' ? stateIcon(state) : null),
      h('span.adm-stat-value', h('span.adm-stat-num', blank(item.value) ? '—' : String(item.value)),
        item.unit && !blank(item.value) ? h('span.adm-stat-unit', item.unit) : null),
      item.hint || item.trend || item.spark ? h('span.adm-stat-hint', item.trend ? h('span.adm-stat-trend', item.trend) : null,
        item.hint ? h('span.adm-stat-hint-text', item.hint) : null, item.spark ? h('span.adm-stat-spark', item.spark) : null) : null,
    ];
    const attrs = {role: 'listitem', 'data-state': state, 'data-stat': item.key};
    return item.onClick
      ? h('button.adm-stat.adm-stat-link', {...attrs, type: 'button', onclick: item.onClick, 'aria-label': item.ariaLabel}, ...body)
      : h('div.adm-stat', attrs, ...body);
  }));
}

/** A real ratio as a bar. Returns null when either side is unknown: no made-up percentages. */
export function meter({value, max, label, state, text}) {
  const v = Number(value);
  const m = Number(max);
  if (blank(value) || blank(max) || !Number.isFinite(v) || !Number.isFinite(m) || m <= 0) return null;
  const ratio = Math.max(0, Math.min(1, v / m));
  const fill = h('span.adm-meter-fill');
  fill.style.width = `${(ratio * 100).toFixed(1)}%`;
  return h('span.adm-meter', {role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': m, 'aria-valuenow': v,
    'aria-label': label ?? undefined, 'aria-valuetext': text ?? `${v} / ${m}`, 'data-state': state ? normal(state) : undefined},
  h('span.adm-meter-track', fill));
}

export function card({title, actions = [], body, footer, dense = false, id} = {}) {
  const head = title || actions?.length ? h('div.adm-card-head', title ? h('h2.adm-card-title', id ? {id} : {}, title) : h('span'),
    actions?.length ? h('div.adm-card-actions', ...actions) : null) : null;
  return h(`section.adm-card${dense ? '.adm-card-dense' : ''}`, id ? {'aria-labelledby': id} : {}, head,
    h('div.adm-card-body', body ?? null), footer ? h('div.adm-card-foot', footer) : null);
}

/** [[label, value], ...] as a two-column list; a null row is left out, an empty value shows —. */
export function descriptionList(rows, {columns = 1} = {}) {
  return h(`dl.adm-dl${columns > 1 ? '.adm-dl-2' : ''}`, rows.filter(Boolean).map(([label, value]) =>
    h('div.adm-dl-row', h('dt', label), h('dd', blank(value) ? '—' : value instanceof Node ? value : String(value)))));
}

function stateBlock(kind, {title, body, action, icon: iconName} = {}) {
  return h(`div.adm-state-block.adm-${kind}`, kind === 'error' ? {role: 'alert'} : {},
    h('span.adm-state-block-icon', icon(iconName ?? (kind === 'error' ? 'circle-alert' : 'inbox'))),
    h('div.adm-state-block-text', h('p.adm-state-block-title', title), body ? h('p.adm-state-block-body', body) : null),
    action ?? null);
}
export const emptyState = opts => stateBlock('empty', opts);
export const errorState = opts => stateBlock('error', opts);

/** An admin API error in words: no permission, not offered by this gateway, or a plain failure. */
export function errorText(error, what = '数据') {
  if (error?.status === 401) return {title: '登录已过期', body: '请重新登录后再打开管理控制台。'};
  if (error?.status === 403) return {title: '没有权限', body: '只有管理员可以查看这里；如果刚被调整过角色，请重新登录。'};
  if (error?.status === 404) return {title: '这台服务没有开放这项功能', body: `网关还不提供${what}接口。`};
  return {title: `${what}读取失败`, body: '网络或服务暂时不可用，可以重试。'};
}

/** A small button. kind: 'primary' | 'default' | 'danger' | 'text'. */
export function button(text, {kind = 'default', onClick, icon: iconName, id, type = 'button', disabled, label} = {}) {
  return h(`button.adm-btn.adm-btn-${kind}`, {type, id, disabled, 'aria-label': label, onclick: onClick},
    iconName ? icon(iconName) : null, text ? h('span', text) : null);
}

export function filterBar({search, filters = [], actions = []} = {}) {
  let input = null;
  if (search) {
    input = h('input.adm-search-input', {type: 'search', placeholder: search.placeholder ?? '搜索', value: search.value ?? '',
      'aria-label': search.label ?? search.placeholder ?? '搜索', id: search.id, autocomplete: 'off'});
    if (search.onInput) input.addEventListener('input', () => search.onInput(input.value));
    if (search.onSubmit) input.addEventListener('keydown', event => event.key === 'Enter' && search.onSubmit(input.value));
  }
  return h('div.adm-filterbar', input ? h('label.adm-search', icon('search'), input) : null,
    filters.length ? h('div.adm-filters', ...filters) : null,
    actions.length ? h('div.adm-filter-actions', ...actions) : null);
}

export function pagination({total, offset, limit, onChange}) {
  const t = Math.max(0, Number(total) || 0);
  const pages = Math.max(1, Math.ceil(t / limit));
  const page = Math.min(pages, Math.floor(offset / limit) + 1);
  const first = t ? offset + 1 : 0;
  const last = Math.min(offset + limit, t);
  return h('nav.adm-pagination', {'aria-label': '翻页'},
    h('span.adm-page-range', t ? `第 ${first}–${last} 条，共 ${t} 条` : '共 0 条'),
    h('div.adm-page-btns',
      button('', {icon: 'chevron-left', label: '上一页', disabled: page <= 1, onClick: () => onChange(Math.max(0, offset - limit))}),
      h('span.adm-page-no', `${page} / ${pages}`),
      button('', {icon: 'chevron-right', label: '下一页', disabled: page >= pages, onClick: () => onChange(offset + limit)})));
}

/**
 * A table: a real <table> on wide containers, label/value cards on narrow ones (admin.css container query).
 * columns: [{key, label, align?: 'left'|'right'|'center', width?, render?(row), primary?}]; the primary column (or the
 * first) is the card's title on narrow screens. Returns the wrapper; el.update({rows, loading, error, selectedKey}).
 */
export function dataTable(options) {
  let opts = {...options};
  const wrap = h('div.adm-table-wrap');
  const keyOf = row => (typeof opts.rowKey === 'function' ? opts.rowKey(row) : row?.[opts.rowKey]);
  const render = () => {
    const cols = opts.columns;
    const primary = cols.find(c => c.primary) ?? cols[0];
    const head = h('thead', h('tr', cols.map(c => {
      const th = h('th', {scope: 'col', 'data-align': c.align}, c.label ?? '');
      if (c.width) th.style.width = typeof c.width === 'number' ? `${c.width}px` : c.width;
      return th;
    })));
    const full = node => h('tbody', h('tr.adm-table-msg', h('td', {colspan: cols.length}, node)));
    let body;
    if (opts.loading && !opts.rows?.length) {
      body = h('tbody', {'aria-busy': 'true'}, Array.from({length: 3}, () => h('tr.adm-table-skel',
        cols.map(() => h('td', h('span.adm-skel'))))));
    } else if (opts.error) {
      body = full(opts.error instanceof Node ? opts.error : errorState(opts.error));
    } else if (!opts.rows?.length) {
      body = full(emptyState(opts.empty ?? {title: '没有数据'}));
    } else {
      body = h('tbody', opts.rows.map(row => {
        const key = keyOf(row);
        const tr = h('tr', {'data-key': key, 'aria-selected': opts.onRowClick ? String(key != null && key === opts.selectedKey) : undefined},
          cols.map(c => {
            const value = c.render ? c.render(row) : row?.[c.key];
            return h(`td${c === primary ? '.adm-td-primary' : ''}`, {'data-label': c.label || undefined, 'data-align': c.align},
              blank(value) ? h('span.adm-muted', '—') : value);
          }));
        if (opts.onRowClick) {
          tr.classList.add('adm-row-link');
          tr.tabIndex = 0;
          tr.addEventListener('click', event => {
            if (event.target.closest('button, a, input, select, textarea, label')) return;
            opts.onRowClick(row);
          });
          tr.addEventListener('keydown', event => {
            if (event.target === tr && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault();
              opts.onRowClick(row);
            }
          });
        }
        return tr;
      }));
    }
    wrap.replaceChildren(h('div.adm-table-inner', h('table.adm-table', opts.caption ? h('caption.adm-sr', opts.caption) : null, head, body)));
    wrap.toggleAttribute('data-loading', Boolean(opts.loading && opts.rows?.length));
  };
  wrap.update = patch => {
    opts = {...opts, ...patch};
    render();
  };
  render();
  return wrap;
}

/** Tabs (role=tablist); arrow keys move between them. el.setActive(key) updates without calling onChange. */
export function tabs({items, active, onChange, label = '切换'}) {
  const list = h('div.adm-tabs', {role: 'tablist', 'aria-label': label});
  const setActive = key => {
    for (const b of list.children) {
      const on = b.dataset.key === key;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  for (const item of items) list.append(h('button.adm-tab', {type: 'button', role: 'tab', 'data-key': item.key,
    onclick: () => { setActive(item.key); onChange?.(item.key); }},
  h('span', item.label), item.count != null ? h('span.adm-tab-count', String(item.count)) : null));
  list.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const all = [...list.children];
    const i = all.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1
      : (i + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
    event.preventDefault();
    all[next].focus();
    all[next].click();
  });
  setActive(active);
  list.setActive = setActive;
  return list;
}

/**
 * A confirmation as a modal <dialog>: what changes (diff rows: label, before, after) and what it does.
 * Resolves true on confirm, false on cancel / Esc / backdrop. Focus starts on 取消 and returns where it was.
 */
export function confirmDialog({title, body, diff, confirmText = '确认', cancelText = '取消', danger = false}) {
  return new Promise(resolve => {
    const back = document.activeElement;
    const titleId = `admConfirm${Math.random().toString(36).slice(2, 8)}`;
    const cancel = button(cancelText, {kind: 'default'});
    const ok = button(confirmText, {kind: danger ? 'danger' : 'primary'});
    ok.classList.add('adm-confirm-ok');
    cancel.classList.add('adm-confirm-cancel');
    const table = diff?.length ? h('table.adm-diff', h('thead', h('tr', h('th', {scope: 'col'}, '项目'), h('th', {scope: 'col'}, '当前'),
      h('th', {scope: 'col'}, '修改后'))), h('tbody', diff.map(([label, before, after]) => h('tr', h('th', {scope: 'row'}, label),
      h('td', blank(before) ? '—' : before), h('td.adm-diff-after', blank(after) ? '—' : after))))) : null;
    const dialog = h('dialog.adm-dialog', {'aria-labelledby': titleId, 'data-danger': String(danger)},
      h('h2.adm-dialog-title', {id: titleId}, title),
      body ? (body instanceof Node ? body : h('p.adm-dialog-body', body)) : null,
      table,
      h('div.adm-dialog-actions', cancel, ok));
    let done = false;
    const close = value => {
      if (done) return;
      done = true;
      dialog.close?.();
      dialog.remove();
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
      resolve(value);
    };
    ok.addEventListener('click', () => close(true));
    cancel.addEventListener('click', () => close(false));
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(false); });
    dialog.addEventListener('click', event => event.target === dialog && close(false));
    document.body.append(dialog);
    if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
    cancel.focus();
  });
}

/**
 * The console's section navigation. groups: [[groupLabel, [{id, label, icon, hidden?}]]]. A side list on wide
 * screens, a horizontally scrolling segmented strip on narrow ones. Items are links (#/admin/<id>) with
 * aria-current on the active one. Returns {el, setActive(id), setCount(id, n, label?), setHidden(id, hidden)}.
 */
export function adminLayout({groups, active, onSelect, onBack, title = '管理控制台'}) {
  const items = new Map();
  const counts = new Map();
  const nav = h('nav.console-nav.adm-nav', {'aria-label': title},
    h('div.adm-nav-head', onBack ? h('button.adm-nav-back', {type: 'button', 'aria-label': '返回设置', onclick: onBack}, icon('chevron-left')) : null,
      h('span.console-nav-title.adm-nav-title', title)),
    groups.map(([label, entries]) => h('div.console-nav-group', {role: 'group', 'aria-label': label}, h('div.console-nav-label', label),
      entries.map(entry => {
        const count = h('span.nav-count', {hidden: true});
        counts.set(entry.id, count);
        const a = h('a.console-nav-item', {href: `#/admin/${entry.id}`, 'data-tab': entry.id, hidden: entry.hidden,
          onclick: event => { event.preventDefault(); onSelect?.(entry.id); }},
        icon(entry.icon), h('span.adm-nav-label', entry.label), count);
        items.set(entry.id, a);
        return a;
      }))));
  const setActive = id => {
    for (const [key, a] of items) {
      if (key === id) {
        a.setAttribute('aria-current', 'page');
        // on the narrow strip, keep the current section in view
        if (a.offsetParent && nav.scrollWidth > nav.clientWidth) a.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
      } else a.removeAttribute('aria-current');
    }
  };
  const setCount = (id, n, label) => {
    const el = counts.get(id);
    if (!el) return;
    el.textContent = String(n ?? '');
    el.hidden = !n;
    if (label) el.setAttribute('aria-label', label);
  };
  const setHidden = (id, hidden) => { if (items.has(id)) items.get(id).hidden = Boolean(hidden); };
  if (active) setActive(active);
  return {el: nav, setActive, setCount, setHidden, item: id => items.get(id)};
}
