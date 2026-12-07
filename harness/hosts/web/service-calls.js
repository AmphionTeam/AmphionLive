/**
 * 服务电话: the phone-ordering and returns stores the voice model was fine-tuned on (duplex_service_calls_v1), for a
 * demo server (GET /demo/service-calls, demos/service-calls/scenarios.json; the same 160 stores live.amphiondev.com
 * serves). The Workspace page draws one of the 80 in the conversation's language at random. A call to a store sends the store's
 * instructions and tools in session.start, as training wrote them after the system prompt; this page plays the
 * store's backend (place_order, lookup_order, submit_return) with results shaped like the store's training sessions.
 *
 * Also the 提示词与工具 view any call shows: the system prompt and tools the model reads (session.ready, show_prompt).
 */

import {messages} from './i18n.js';
import TEXT from './locales/service-calls.js';

const t = messages(TEXT);

let data; // {prompt: {system_prompt, tools, contract}, stores: [...]}, or null outside a demo server

/** The calls this page offers: ordering. The returns stores stay in the data, left out here. */
const OFFERED_KINDS = new Set(['order']);

export async function loadServiceCalls() {
  try {
    const response = await fetch('/demo/service-calls', {cache: 'no-cache'});
    data = response.ok ? await response.json() : null;
  } catch {
    data = null;
  }
  if (Array.isArray(data?.stores)) data = {...data, stores: data.stores.filter(store => OFFERED_KINDS.has(store.kind))};
  return data;
}

export function serviceStores(lang, kind) {
  return (data?.stores ?? []).filter(store => store.lang === lang && (!kind || store.kind === kind));
}

export function serviceStore(id) {
  return data?.stores.find(store => store.id === id);
}

/**
 * A store's call has no computer behind it, but delegate stays in its tools block (the model was trained with delegate
 * beside a client's tools; the server keeps it whatever without_tools says). This line, after the store's own
 * instructions, says there is nobody to hand work to (as PAGE_ONLY_SITE / PAGE_ONLY_GAME in workspace-preview.js), and
 * the page answers a delegate call with "There is no computer on this call" (app.js runServiceTool).
 */
export const SERVICE_NO_COMPUTER = {
  en: 'There is no computer on this call to hand work to: if the store\'s tools cannot do something, tell the caller '
    + 'briefly that it cannot be done on the phone instead of delegating.',
  zh: '这通电话没有可以交办任务的电脑：店里的工具做不到的事，就简短告诉对方电话里办不了，不要委派。',
};

/** A store's instructions as its call sends them: its own, then the no-computer line in its language. */
export function serviceInstructions(store) {
  if (!store?.instructions) return '';
  return `${store.instructions.trimEnd()}\n\n${SERVICE_NO_COMPUTER[store.lang === 'zh' ? 'zh' : 'en']}`;
}

/** A service call's system message: the store's instructions alone (base_prompt false), with no coding-assistant
 * prompt in front, as 1123v4 trains. */
export function servicePrompt(store) {
  return serviceInstructions(store);
}

/**
 * A store's line saves nothing about its callers: the memory tool stays out of a service call (without_tools).
 * delegate cannot: a session with tools of its own always has it (the server ignores it in without_tools).
 */
export const SERVICE_WITHOUT_TOOLS = ['memory'];

/** Every tool in the system message's tools block: the contract's (delegate, not memory), then the store's. */
export function servicePromptTools(store) {
  return [...data.prompt.tools.filter(tool => !SERVICE_WITHOUT_TOOLS.includes(tool.name)), ...store.tools];
}

/** Each store kind's heading in the page language. */
export const KIND_TITLE = {order: t('kind.order'), returns: t('kind.returns')};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The MiMo system prefix, including the separate tools message before the prompt. */
export function renderMiMoSystemPrompt(systemPrompt, tools = []) {
  const message = text => `<|im_start|>system\n${text}<|im_end|>`;
  if (!tools.length) return message(systemPrompt);
  const definitions = tools.map(tool =>
    // MiMo's tojson renders one definition per line with spaces after JSON separators.
    JSON.stringify({type: 'function', function: tool})
      .replace(/"(?:[^"\\]|\\.)*"|[,:]/g, token => token.length === 1 ? token + ' ' : token));
  const block = `You are provided with the following tools:\n\n<tools>\n${definitions.join('\n')}\n</tools>`;
  return message(block) + message(systemPrompt);
}

/** The model's system prefix, ready to copy as one piece. */
export function renderPromptView(container, {systemPrompt, tools = [], note = ''}) {
  container.replaceChildren();
  if (note) container.append(el('p', 'prompt-note', note));
  const raw = renderMiMoSystemPrompt(systemPrompt, tools);
  const prompt = el('section', 'prompt-block');
  const head = el('div', 'prompt-block-head');
  const text = el('pre', 'prompt-code prompt-text', raw);
  const copy = el('button', 'pill-btn', t('prompt.copy'));
  copy.type = 'button';
  copy.setAttribute('aria-live', 'polite');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(raw);
      copy.textContent = t('prompt.copied');
    } catch {
      const selection = document.getSelection();
      if (!selection) {
        copy.textContent = t('prompt.copyManually');
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      selection.removeAllRanges();
      selection.addRange(range);
      copy.textContent = t('prompt.selected');
    }
  });
  head.append(el('h3', '', t('prompt.title')), el('span', 'prompt-count', t('prompt.tools', {count: tools.length})), copy);
  prompt.append(head, text);
  container.append(prompt);
}

const SPLIT = /\s*[,、]\s*/;

/** A store's menu as its instructions write it (``Menu:`` / ``菜单：``, then ``[category]`` / ``【类别】`` and
 * ``- name  price; option: a, b; ...`` lines), with what is sold out today and the hours/delivery line. */
export function parseMenu(instructions) {
  const lines = instructions.split('\n').map(line => line.trim());
  const start = lines.findIndex(line => /^(Menu:|菜单：)$/.test(line));
  if (start < 0) return null;
  const sold = /(?:Sold out today: ([^.]+)\.|今天售罄：([^。]+)。)/.exec(instructions);
  const soldOut = new Set(sold ? (sold[1] ?? sold[2]).split(SPLIT) : []);
  const sections = [];
  for (const line of lines.slice(start + 1)) {
    const category = /^[\[【](.+?)[\]】]$/.exec(line);
    if (category) {
      sections.push({name: category[1], items: []});
      continue;
    }
    const item = /^-\s*(.+?)(?:\s{2,}|\u3000)([^;；]+?)(?:\s*[;；]\s*(.*))?$/.exec(line);
    if (!item) break;
    if (!sections.length) sections.push({name: '', items: []});
    const options = (item[3] ?? '').split(/\s*[;；]\s*/).filter(Boolean).map(text => {
      const [, label = '', choices = text] = /^(.+?)[:：]\s*(.*)$/.exec(text) ?? [];
      return {label: label.replace(/\s*\(must choose\)|须选/g, '').trim(), required: /must choose|须选/.test(label),
        choices: choices.split(SPLIT).filter(Boolean)};
    });
    sections.at(-1).items.push({name: item[1].trim(), price: item[2].trim(), options, soldOut: soldOut.has(item[1].trim())});
  }
  const hours = lines.find(line => /^(Open \d|营业时间)/.test(line)) ?? '';
  return sections.some(section => section.items.length) ? {sections, hours} : null;
}

function menuCard(menu) {
  const box = el('section', 'prompt-block service-menu');
  box.append(el('h3', '', t('menu.title')));
  if (menu.hours) box.append(el('p', 'prompt-note', menu.hours));
  for (const section of menu.sections) {
    if (section.name) box.append(el('div', 'menu-category', section.name));
    for (const item of section.items) {
      const row = el('div', `menu-item${item.soldOut ? ' sold-out' : ''}`);
      const head = el('div', 'menu-item-head');
      const name = el('span', 'menu-item-name');
      name.append(el('span', 'menu-item-text', item.name));
      if (item.soldOut) name.append(el('span', 'menu-tag sold', t('menu.soldOut')));
      head.append(name, el('span', 'menu-item-price', item.price));
      row.append(head);
      for (const option of item.options) {
        const line = el('div', 'menu-option');
        const label = el('span', 'menu-option-label', option.label);
        if (option.required) label.append(el('span', 'menu-tag required', t('menu.required')));
        const choices = el('span', 'menu-choices');
        choices.append(...option.choices.map(choice => el('span', 'menu-choice', choice)));
        line.append(label, choices);
        row.append(line);
      }
      box.append(row);
    }
  }
  return box;
}

/** What a caller needs in front of them: an ordering store's menu, or the orders a returns store's backend knows. */
export function renderStoreCard(store) {
  const menu = store.kind === 'order' ? parseMenu(store.instructions) : null;
  if (menu) return menuCard(menu);
  const box = el('section', 'prompt-block');
  if (store.kind === 'returns' && store.customers.length) {
    box.append(el('h3', '', t('orders.title')), el('p', 'prompt-note', t('orders.note')));
    for (const customer of store.customers) box.append(customerCard(customer));
  }
  return box;
}

function customerCard(customer) {
  const card = el('div', 'service-customer');
  card.append(el('div', 'service-customer-phone', t('customer.phone', {phone: customer.phone})));
  for (const order of customer.orders) {
    const items = order.items.map(item => `${item.name}${item.variant ? ` (${item.variant})` : ''}`
      + `${item.quantity > 1 ? ` ×${item.quantity}` : ''}`).join(', ');
    const line = el('div', 'service-order');
    line.append(el('code', '', order.order_id),
      el('span', '', ` · ${order.delivered_date ? t('order.delivered', {date: order.delivered_date}) : order.status}`
        + ` · ${items} · ${t('order.paid', {total: order.total_paid})}`));
    card.append(line);
  }
  return card;
}

/**
 * The drawn store: what it is, how its calls go, the customers its backend knows, and (`prompt`) the prompt, which the
 * Workspace page shows on its own Configuration tab instead.
 */
export function renderStoreDetails(container, store, {prompt: withPrompt = true} = {}) {
  container.replaceChildren();
  if (!store) return;
  const head = el('header', 'service-head');
  const title = el('div', 'service-title');
  title.append(el('h2', '', store.name));
  const meta = el('p', 'service-meta', t('store.meta', {kind: KIND_TITLE[store.kind],
    lang: store.lang === 'zh' ? t('store.langZh') : t('store.langEn'), id: store.store_id, sessions: store.sessions,
    percent: Math.round(store.greet_first * 100)}));
  head.append(title, meta);
  container.append(head);
  if (store.kind === 'order') {
    container.append(el('p', 'prompt-note service-hint', t('store.orderHint')));
  }
  container.append(renderStoreCard(store));
  if (!withPrompt) return;
  const prompt = el('div');
  renderPromptView(prompt, {systemPrompt: servicePrompt(store), tools: servicePromptTools(store),
    note: t('store.promptNote')});
  container.append(prompt);
}

const digits = text => String(text ?? '').replace(/\D/g, '');
const pick = list => list[Math.floor(Math.random() * list.length)];

function freshId(template) {
  // the same letters, new digits: D319 -> D584, TH0390084 -> TH7715203
  return String(template).replace(/\d/g, () => String(Math.floor(Math.random() * 10)));
}

/** The store's backend for one call: what its tools return, in the shapes its training sessions saw. */
export class ServiceBackend {
  constructor(store) {
    this.store = store;
  }

  results(name, shape) {
    const all = this.store.results ?? {};
    return all[`${name}:${shape}`] ?? Object.entries(all).filter(([key]) => key.startsWith(`${name}:`))
      .flatMap(([, list]) => list);
  }

  run(name, args = {}) {
    if (name === 'lookup_order') return this.lookup(args);
    if (name === 'place_order') {
      const scheduled = args.time && !/^\s*(asap|now|尽快|马上)\s*$/i.test(String(args.time));
      const shapes = this.results('place_order', `${args.fulfillment || 'pickup'}${scheduled ? '-scheduled' : ''}`);
      const template = shapes.length ? pick(shapes) : {status: 'ok', order_no: 'A100', ready_in_minutes: 20};
      const result = {...template, order_no: freshId(template.order_no)};
      if ('scheduled_for' in result && scheduled) result.scheduled_for = String(args.time);
      return result;
    }
    if (name === 'submit_return') {
      const shapes = this.results('submit_return', `${args.resolution}-${args.return_method}`);
      const template = shapes.length ? pick(shapes) : {status: 'ok', return_id: 'R1000000'};
      return {...template, return_id: freshId(template.return_id)};
    }
    return undefined;
  }

  lookup({order_id: orderId, phone}) {
    const id = String(orderId ?? '').trim().toUpperCase();
    for (const customer of this.store.customers ?? []) {
      if (id) {
        const order = customer.orders.find(o => o.order_id.toUpperCase() === id);
        if (order) return {found: true, order};
      } else if (digits(phone) && digits(phone) === digits(customer.phone)) {
        return customer.orders.length > 1 ? {found: true, orders: customer.orders} : {found: true, order: customer.orders[0]};
      }
    }
    return {found: false};
  }
}
