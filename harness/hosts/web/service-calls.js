/**
 * 服务电话: the phone-ordering and returns stores the voice model was fine-tuned on (duplex_service_calls_v1), for a
 * demo server (GET /demo/service-calls, demos/service-calls/scenarios.json). A call to a store sends the store's
 * instructions and tools in session.start, as training wrote them after the system prompt; this page plays the
 * store's backend (place_order, lookup_order, submit_return) with results shaped like the store's training sessions.
 *
 * Also the 提示词与工具 view any call shows: the system prompt and tools the model reads (session.ready, show_prompt).
 */

let data; // {prompt: {system_prompt, tools, contract}, stores: [...]}, or null outside a demo server

export async function loadServiceCalls() {
  try {
    const response = await fetch('/demo/service-calls', {cache: 'no-cache'});
    data = response.ok ? await response.json() : null;
  } catch {
    data = null;
  }
  return data;
}

export function serviceStores(lang, kind) {
  return (data?.stores ?? []).filter(store => store.lang === lang && (!kind || store.kind === kind));
}

export function serviceStore(id) {
  return data?.stores.find(store => store.id === id);
}

/** A service call's system message: the store's own instructions alone (base_prompt false), with no
 * coding-assistant prompt in front, as 1123v4 trains. */
export function servicePrompt(store) {
  return store.instructions;
}

/** A store's line saves nothing about its callers: the memory tool stays out of a service call (without_tools). */
export const SERVICE_WITHOUT_TOOLS = ['memory'];

/** Every tool in the system message's tools block: the contract's (delegate; no memory), then the store's. */
export function servicePromptTools(store) {
  return [...data.prompt.tools.filter(tool => !SERVICE_WITHOUT_TOOLS.includes(tool.name)), ...store.tools];
}

export const KIND_TITLE = {order: {zh: '点餐', en: 'Ordering'}, returns: {zh: '退换货', en: 'Returns'}};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** One tool: its name and description, the parameters folded. */
function toolItem(tool, own) {
  const item = el('details', 'prompt-tool');
  const summary = el('summary');
  summary.append(el('code', 'prompt-tool-name', tool.name),
    el('span', `prompt-tool-tag${own ? ' own' : ''}`, own ? '本场景' : '通用'));
  item.append(summary, el('p', 'prompt-tool-desc', tool.description ?? ''),
    el('pre', 'prompt-code', JSON.stringify(tool.parameters ?? {}, null, 2)));
  return item;
}

/**
 * The system prompt and tools block: ``tools`` in prompt order, ``own`` the names this call or store brings (the
 * rest are the contract's). ``note`` says where they come from.
 */
export function renderPromptView(container, {systemPrompt, tools = [], own = new Set(), note = ''}) {
  container.replaceChildren();
  if (note) container.append(el('p', 'prompt-note', note));
  const prompt = el('section', 'prompt-block');
  const head = el('div', 'prompt-block-head');
  head.append(el('h3', '', '系统提示词'), el('span', 'prompt-count', `${systemPrompt.length} 字符`));
  prompt.append(head, el('pre', 'prompt-code prompt-text', systemPrompt));
  const list = el('section', 'prompt-block');
  const toolsHead = el('div', 'prompt-block-head');
  toolsHead.append(el('h3', '', '工具'), el('span', 'prompt-count', `${tools.length} 个`));
  list.append(toolsHead);
  if (!tools.length) list.append(el('p', 'prompt-note', '这通对话没有工具（语音问答模式）。'));
  for (const tool of tools) list.append(toolItem(tool, own.has(tool.name)));
  container.append(prompt, list);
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

function menuCard(menu, lang) {
  const box = el('section', 'prompt-block service-menu');
  box.append(el('h3', '', lang === 'zh' ? '菜单' : '菜单 Menu'));
  if (menu.hours) box.append(el('p', 'prompt-note', menu.hours));
  for (const section of menu.sections) {
    if (section.name) box.append(el('div', 'menu-category', section.name));
    for (const item of section.items) {
      const row = el('div', `menu-item${item.soldOut ? ' sold-out' : ''}`);
      const head = el('div', 'menu-item-head');
      const name = el('span', 'menu-item-name');
      name.append(el('span', 'menu-item-text', item.name));
      if (item.soldOut) name.append(el('span', 'menu-tag sold', '今天售罄'));
      head.append(name, el('span', 'menu-item-price', item.price));
      row.append(head);
      for (const option of item.options) {
        const line = el('div', 'menu-option');
        const label = el('span', 'menu-option-label', option.label);
        if (option.required) label.append(el('span', 'menu-tag required', '必选'));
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
  if (menu) return menuCard(menu, store.lang);
  const box = el('section', 'prompt-block');
  if (store.kind === 'returns' && store.customers.length) {
    box.append(el('h3', '', '可以查询的订单'),
      el('p', 'prompt-note', '页面扮演店铺后台：报下面的电话或订单号，lookup_order 会查到这些订单（来自训练数据）；其他号码查不到。'));
    for (const customer of store.customers) box.append(customerCard(customer));
  }
  return box;
}

function customerCard(customer) {
  const card = el('div', 'service-customer');
  card.append(el('div', 'service-customer-phone', `电话 ${customer.phone}`));
  for (const order of customer.orders) {
    const items = order.items.map(item => `${item.name}${item.variant ? ` (${item.variant})` : ''}`
      + `${item.quantity > 1 ? ` ×${item.quantity}` : ''}`).join(', ');
    const line = el('div', 'service-order');
    line.append(el('code', '', order.order_id),
      el('span', '', ` · ${order.delivered_date ? `${order.delivered_date} 送达` : order.status} · ${items}`
        + ` · 实付 ${order.total_paid}`));
    card.append(line);
  }
  return card;
}

/** The store picked on the start screen: what it is, how its calls go, the customers its backend knows, the prompt. */
export function renderStoreDetails(container, store) {
  container.replaceChildren();
  const head = el('header', 'service-head');
  const title = el('div', 'service-title');
  title.append(el('h2', '', store.name),
    el('span', `service-badge${store.split === 'test' ? ' test' : ''}`, store.split === 'test' ? '测试集（未训练）' : '训练集'));
  const meta = el('p', 'service-meta', `${KIND_TITLE[store.kind].zh} · ${store.lang === 'zh' ? '中文' : 'English'}`
    + ` · ${store.store_id} · 数据中 ${store.sessions} 通电话，${Math.round(store.greet_first * 100)}% 由客服先开口`);
  head.append(title, meta);
  container.append(head);
  if (store.kind === 'order') {
    container.append(el('p', 'prompt-note service-hint',
      '页面扮演店铺后台：确认下单后 place_order 会返回订单号和时间，格式与训练数据相同。'));
  }
  container.append(renderStoreCard(store));
  const prompt = el('div');
  renderPromptView(prompt, {systemPrompt: servicePrompt(store), tools: servicePromptTools(store),
    own: new Set(store.tools.map(tool => tool.name)),
    note: '模型读到的系统消息：只有这家店的说明，不带编程助手的通用提示词；工具里不放 memory。'});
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
