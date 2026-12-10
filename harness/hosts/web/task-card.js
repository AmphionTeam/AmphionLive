// What a remote task card shows of the computer's work (REMOTE-DELEGATION.md §2, task.update steps / files /
// output / summary). Always visible: the conclusion and the changed files; behind 「查看过程」: the steps and the
// end of the last command's output. Every field is optional: a computer that sends none keeps the plain detail.
// Text only (textContent), never HTML: it comes from the computer.

import {messages} from './i18n.js';
import TEXT from './locales/task-card.js';

const text = messages(TEXT);

const KIND = {read: text('kind.read'), edit: text('kind.edit'), run: text('kind.run'), search: text('kind.search'), other: '·'};
const MAX_STEPS = 8;
const MAX_FILES = 50;

/** Builds the parts of a card that show activity; `card` is the object app.js keeps per task. */
export function attachActivity(card, doc = document) {
  const make = (tag, className) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    return el;
  };
  card.summary = make('div', 'task-summary');
  card.files = make('ul', 'task-files');
  card.more = make('button', 'task-more');
  card.more.type = 'button';
  card.process = make('div', 'task-process');
  card.steps = make('ol', 'task-steps');
  card.outputLabel = make('div', 'task-output-label');
  card.outputLabel.textContent = text('output.label');
  card.output = make('pre', 'task-output');
  card.output.tabIndex = 0; // scrollable by keyboard
  card.process.append(card.steps, card.outputLabel, card.output);
  card.expanded = false;
  card.activity = {};
  card.more.addEventListener('click', () => {
    card.expanded = !card.expanded;
    paint(card);
  });
  for (const el of [card.summary, card.files, card.more, card.process]) el.hidden = true;
  return [card.summary, card.files, card.more, card.process];
}

/** Applies the activity fields of one task.update; a field left out keeps what the card showed. */
export function renderActivity(card, t) {
  const a = card.activity;
  if (Array.isArray(t.steps)) a.steps = t.steps.filter(s => s && typeof s.text === 'string').slice(-MAX_STEPS);
  if (Array.isArray(t.files)) a.files = t.files.filter(f => f && typeof f.path === 'string').slice(0, MAX_FILES);
  if (typeof t.output === 'string') a.output = t.output;
  if (typeof t.summary === 'string') a.summary = t.summary;
  paint(card);
}

/** Whether the card has a conclusion of its own, so the plain detail would only repeat it. */
export function hasSummary(card) {
  return Boolean(card.activity?.summary);
}

/** Accept a task's terminal event once for automatic speech, including one received before its first card update. */
export function finishLocalTask(tasks, id) {
  const task = tasks.get(id) ?? {};
  if (task.resultSeen) return null;
  Object.assign(task, {live: false, resultSeen: true});
  tasks.set(id, task);
  return task;
}

function paint(card) {
  const {steps = [], files = [], output = '', summary = ''} = card.activity;
  card.summary.textContent = summary;
  card.summary.hidden = !summary;

  card.files.replaceChildren(...files.map(f => fileRow(card.files.ownerDocument, f)));
  card.files.hidden = files.length === 0;

  const process = steps.length > 0 || Boolean(output);
  card.more.hidden = !process;
  card.more.textContent = card.expanded ? text('process.hide')
    : steps.length ? text('process.showCount', {count: steps.length}) : text('process.show');
  card.more.setAttribute('aria-expanded', String(card.expanded));
  card.process.hidden = !process || !card.expanded;
  card.steps.replaceChildren(...steps.map(s => stepRow(card.steps.ownerDocument, s)));
  card.steps.hidden = steps.length === 0;
  card.output.textContent = output;
  card.output.hidden = card.outputLabel.hidden = !output;
}

function fileRow(doc, f) {
  const li = doc.createElement('li');
  const path = doc.createElement('span');
  path.className = 'task-file-path';
  path.textContent = f.path;
  path.title = f.path;
  const added = doc.createElement('span');
  added.className = 'task-added';
  added.textContent = `+${count(f.added)}`;
  const removed = doc.createElement('span');
  removed.className = 'task-removed';
  removed.textContent = `−${count(f.removed)}`;
  li.append(path, added, removed);
  return li;
}

function stepRow(doc, s) {
  const li = doc.createElement('li');
  li.dataset.kind = KIND[s.kind] ? s.kind : 'other';
  const kind = doc.createElement('span');
  kind.className = 'task-step-kind';
  kind.textContent = KIND[li.dataset.kind];
  kind.setAttribute('aria-hidden', 'true');
  const text = doc.createElement('span');
  text.className = 'task-step-text';
  text.textContent = s.text;
  li.append(kind, text);
  return li;
}

function count(n) {
  return Number.isInteger(n) && n >= 0 ? n : 0;
}
