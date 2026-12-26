window.FOURHZ_CONFIG = Object.freeze({"region":"global","portalBase":"/api","apihubBase":"https://api.fourhz.ai","defaultLocale":"en"});

// Only the embedded demo receives voice actions. The parent owns preview-only
// history. No access to the host page, account, microphone or system input.
if (window.parent !== window) {
  let sent;
  const announce = () => {
    // Hosted previews add a private route prefix. Report only the site path.
    const page = location.pathname.replace(/^\/demo-preview\/[^/]+\//, '/');
    if (page !== sent) parent.postMessage({type: 'amphion.preview.route', page}, '*');
    sent = page;
  };
  addEventListener('pageshow', announce);
  addEventListener('popstate', announce);
  // The site is a SPA. Its title changes on client-side navigation.
  new MutationObserver(announce).observe(document.head, {childList: true, subtree: true, characterData: true});

  addEventListener('message', event => {
    const call = event.data;
    if (event.source !== parent || call?.type !== 'amphion.tool' || call.name !== 'scroll'
        || typeof call.id !== 'string' || !['up', 'down'].includes(call.arguments?.direction)) return;
    // Most routes scroll the document. The documentation can use an inner pane.
    const root = document.scrollingElement;
    if (!root) return;
    const area = root.scrollHeight > root.clientHeight + 1 ? root :
      [...document.querySelectorAll('main, article, [role="main"], main *, [role="main"] *')]
        .find(node => node.clientWidth >= innerWidth * 0.45 && node.clientHeight >= innerHeight * 0.45
          && node.scrollHeight > node.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) ?? root;
    const direction = call.arguments.direction;
    const before = area.scrollTop;
    const step = Math.round(area.clientHeight * 0.82) * (direction === 'up' ? -1 : 1);
    const edge = direction === 'up' ? 'top' : 'bottom';
    const reply = result => parent.postMessage({type: 'amphion.tool.result', id: call.id, result}, '*');
    if (step < 0 ? before <= 0 : before >= area.scrollHeight - area.clientHeight) {
      return reply({ok: true, direction, moved: false, edge});
    }

    // The parent starts the next screen on our reply. Wait for this screen to land first.
    // A viewport scroll emits scrollend on the document, a docs pane on the element.
    const events = area === root ? document : area;
    let idle, deadline;
    const finish = () => {
      clearTimeout(deadline);
      clearTimeout(idle);
      events.removeEventListener('scrollend', finish);
      events.removeEventListener('scroll', progress);
      const moved = area.scrollTop !== before;
      reply(moved ? {ok: true, direction, moved} : {ok: false, direction, moved, error: 'page did not scroll'});
    };
    // Browsers without scrollend finish after a short pause in scroll events.
    const progress = () => {
      clearTimeout(idle);
      idle = setTimeout(finish, 120);
    };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      area.scrollBy({top: step, behavior: 'instant'});
      finish();
      return;
    }
    events.addEventListener('scrollend', finish);
    events.addEventListener('scroll', progress, {passive: true});
    deadline = setTimeout(finish, 2500);
    area.scrollBy({top: step, behavior: 'smooth'});
  });
}
