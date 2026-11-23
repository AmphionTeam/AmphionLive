// To-do list: the whole app state is `todos`; every change calls save() and render().
// The items live in todos.json beside this page, so whoever edits the project files sees the same list.

const CONFIG = {
  dataFile: 'todos.json',
};

const $ = id => document.getElementById(id);

let todos = []; // [{id, text, done}], read from todos.json
let filter = 'all'; // 'all' | 'active' | 'done'

async function load() {
  try {
    const response = await fetch(CONFIG.dataFile, {cache: 'no-store'});
    const saved = response.ok ? await response.json() : [];
    return Array.isArray(saved) ? saved : [];
  } catch {
    return []; // a missing or broken file starts an empty list
  }
}

/** Writes the list back to todos.json; the demo server accepts the PUT. Opened any other way, nothing is saved. */
function save() {
  fetch(CONFIG.dataFile, {
    method: 'PUT',
    headers: {'content-type': 'application/json'},
    body: `${JSON.stringify(todos, null, 2)}\n`,
  }).catch(() => undefined);
}

function update() {
  save();
  render();
}

function add(text) {
  const id = Math.max(0, ...todos.map(t => t.id)) + 1;
  todos.push({id, text, done: false});
  update();
}

function toggle(id) {
  const todo = todos.find(t => t.id === id);
  todo.done = !todo.done;
  update();
}

function remove(id) {
  todos = todos.filter(t => t.id !== id);
  update();
}

function clearDone() {
  todos = todos.filter(t => !t.done);
  update();
}

function visible() {
  if (filter === 'active') return todos.filter(t => !t.done);
  if (filter === 'done') return todos.filter(t => t.done);
  return todos;
}

function render() {
  const list = $('list');
  list.replaceChildren(...visible().map(todo => {
    const item = document.createElement('li');
    item.className = todo.done ? 'done' : '';

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = todo.done;
    check.addEventListener('change', () => toggle(todo.id));

    const text = document.createElement('span');
    text.className = 'text';
    text.textContent = todo.text;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete';
    del.textContent = '×';
    del.setAttribute('aria-label', '删除');
    del.addEventListener('click', () => remove(todo.id));

    item.append(check, text, del);
    return item;
  }));
  if (!list.children.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = todos.length ? '这里没有事项' : '全部完成了 🎉';
    list.append(empty);
  }

  const left = todos.filter(t => !t.done).length;
  $('count').textContent = `还剩 ${left} 项`;
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.classList.toggle('active', button.dataset.filter === filter);
  }
}

$('addForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('newTodo').value.trim();
  if (!text) return;
  add(text);
  $('newTodo').value = '';
});

for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    render();
  });
}

$('clearDone').addEventListener('click', clearDone);

load().then(items => {
  todos = items;
  render();
});
