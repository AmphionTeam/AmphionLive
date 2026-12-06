function scenePicker(panel, catalog, modules, invoke) {
  const choice = panel.querySelector('[data-scene]');
  const store = panel.querySelector('[data-store]');
  const hint = panel.querySelector('[data-hint]');
  const preview = panel.querySelector('[data-preview]');
  const toggle = panel.querySelector('input');
  const start = panel.querySelector('button');
  const status = panel.querySelector('[role=status]');
  let runner, selection = 0, locked = false;
  let cachedName, cachedData;
  // Load the web host's modules on this output's origin, using the same blob mechanism as the audio worklets.
  const urls = new Map();
  function moduleUrl(file) {
    if (!urls.has(file)) {
      const source = modules[file].replace(/^(import .+? from ['"])\.\/([^'"]+)(['"];)/gm,
        (_, start, dependency, end) => start + moduleUrl(dependency) + end);
      urls.set(file, URL.createObjectURL(new Blob([source], {type: 'text/javascript'})));
    }
    return urls.get(file);
  }
  window.addEventListener('pagehide', () => urls.forEach(url => URL.revokeObjectURL(url)), {once: true});
  const add = (select, id, title) => select.add(new Option(title, id));
  add(choice, 'plain', 'Plain conversation');
  for (const w of catalog.workspaces) add(choice, w.id, w.title);
  add(choice, 'service', 'Simulated store order');
  for (const lang of ['en', 'zh']) {
    const group = document.createElement('optgroup');
    group.label = lang === 'en' ? 'English' : '中文';
    for (const s of catalog.stores.filter(s => s.lang === lang)) group.append(new Option(s.name, s.id));
    store.append(group);
  }
  const id = () => choice.value === 'service' ? store.value : choice.value;
  function lock(value) {
    locked = value;
    choice.disabled = store.disabled = value;
    toggle.disabled = value || choice.value !== 'plain';
    start.disabled = value || !runner;
  }

  function gameFrame(title, files) {
    const frame = document.createElement('iframe');
    frame.title = title;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.cssText = 'width:100%;height:26rem;border:0';
    const doc = new DOMParser().parseFromString(files['index.html'], 'text/html');
    const style = doc.createElement('style');
    style.textContent = files['style.css'];
    doc.querySelector('link[rel="stylesheet"]').replaceWith(style);
    const script = doc.createElement('script');
    script.textContent = files['script.js'];
    doc.querySelector('script[src="script.js"]').replaceWith(script);
    for (const [file, url] of Object.entries(files).filter(([file]) => file.endsWith('.mp3'))) {
      const clip = doc.createElement('link');
      clip.id = 'clip-' + file.split('/').pop().slice(0, -4);
      clip.href = url;
      doc.head.append(clip);
    }
    frame.dataset.loading = '1';
    frame.onload = () => { delete frame.dataset.loading; };
    frame.src = 'about:blank';
    frame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML;
    preview.replaceChildren(frame);
    return frame;
  }

  async function storeRunner(shop, version) {
    const service = await import(moduleUrl('service-calls.js'));
    if (version !== selection) return;
    const backend = new service.ServiceBackend(shop);
    const menu = service.parseMenu(shop.instructions);
    const item = menu?.sections.flatMap(section => section.items).find(item => !item.soldOut)?.name;
    hint.textContent = shop.lang === 'zh'
      ? '试着说：“我想点' + (item || '一份餐') + '，自取。” 核对订单后说：“确认下单。”'
      : 'Try saying “I’d like ' + (item || 'to place an order') + ' for pickup.” After the readback, say “Yes, please place the order.”';
    preview.append(service.renderStoreCard(shop));
    return {run: call => backend.run(call.name, call.arguments)};
  }

  async function workspaceRunner(w, files, version) {
    const host = await import(moduleUrl('workspace-preview.js'));
    if (version !== selection) return;
    // All workspace reads and navigation stay inside this cell's saved snapshot.
    host.configureWorkspaces({previewUrl: () => 'about:blank', request: async path => {
      if (path === '/demo/workspaces') return Response.json({workspaces: [w], read_only: true});
      const file = new URL(path, 'https://notebook.invalid').searchParams.get('path');
      return Object.hasOwn(files, file) ? new Response(files[file]) : new Response(null, {status: 404});
    }});
    await host.loadDemoWorkspaces();
    if (version !== selection) return;
    let frame;
    async function showPage(route) {
      const url = new URL(route, 'https://notebook.invalid');
      const page = w.pages.find(p => new URL(p.page, url.origin).pathname === url.pathname &&
                                      new URL(p.page, url.origin).hash === url.hash);
      if (!page || version !== selection) return false;
      const title = document.createElement('strong');
      title.textContent = w.title + ' · ' + page.page;
      const text = document.createElement('div');
      text.style.whiteSpace = 'pre-wrap';
      text.textContent = await host.pageText(w.name, page.page, url.searchParams.get('lang'), page.text, 4500);
      if (version !== selection) return false;
      preview.replaceChildren(title, text);
      return true;
    }
    if (w.pages) {
      await showPage(w.pages[0].page);
    } else {
      frame = gameFrame(w.title, files);
    }
    if (version !== selection) return;
    return {run: async call => {
      if (w.name === 'voice-cloning' && call.name === 'change_setting') {
        return call.arguments?.name === 'voice' && call.arguments?.value === 'default'
          ? {voice: 'default'} : {error: 'Only the default voice can be restored here.'};
      }
      const result = await host.runDemoTool({workspace: w.name}, call, '', frame, showPage);
      if (result?.voice_clip instanceof Blob) {
        const {voice_clip: clip, ...answer} = result;
        const voice = await import(moduleUrl('voice-clone.js'));
        return {...answer, voice_sample: (await voice.prepareSample(clip, answer.voice)).pcm};
      }
      return result;
    }};
  }

  async function prepare() {
    const version = ++selection;
    runner = null;
    const name = id();
    const isStore = choice.value === 'service';
    store.parentElement.hidden = !isStore;
    toggle.parentElement.hidden = choice.value !== 'plain';
    preview.replaceChildren();
    lock(locked);
    const spec = catalog.workspaces.find(w => w.id === name);
    hint.textContent = spec ? 'Try saying “' + spec.hint + '”' : '';
    status.textContent = 'Loading scene…';
    try {
      if (name === 'plain') {
        runner = {};
      } else {
        const data = name === cachedName ? cachedData : await invoke('scene', name);
        if (version !== selection) return;
        cachedName = name;
        cachedData = data;
        const next = isStore ? await storeRunner(data.store, version)
                             : await workspaceRunner(data.workspace, data.files, version);
        if (version !== selection) return;
        runner = next;
      }
      if (version === selection) status.textContent = 'Ready';
    } catch (error) {
      if (version === selection) status.textContent = 'Could not load this scene. Select it again to retry. ' + error;
    } finally {
      if (version === selection) lock(locked);
    }
    return version === selection && Boolean(runner);
  }
  choice.onchange = store.onchange = prepare;
  prepare();
  return {id, lock, prepare, run: call => runner.run(call)};
}
