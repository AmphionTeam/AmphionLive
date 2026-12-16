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
    area.scrollBy({top: Math.round(area.clientHeight * 0.82) * (direction === 'up' ? -1 : 1), behavior: 'instant'});
    const result = {ok: true, direction, moved: area.scrollTop !== before};
    if (!result.moved) result.edge = direction === 'up' ? 'top' : 'bottom';
    parent.postMessage({type: 'amphion.tool.result', id: call.id, result}, '*');
  });
}
