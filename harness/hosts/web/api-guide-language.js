// api-guide.html is the English guide and the address the app's Settings › Account › API / SK links to. A reader whose
// AmphionLive language is Chinese (the app's language switch, kept in this browser under the same key as i18n.js)
// goes on to the Chinese guide, keeping the section they asked for; ?lang=en stays here, ?lang=zh goes there. A plain
// script in <head>, so the redirect happens before the English page paints.
(() => {
  const asked = new URLSearchParams(location.search).get('lang') ?? '';
  let choice = asked;
  if (!choice) {
    try {
      choice = localStorage.getItem('amphionlive.app.language') ?? localStorage.getItem('livecode.app.language') ?? '';
    } catch {
      // storage blocked: English, as in the app
    }
  }
  if (/^zh/i.test(choice)) location.replace(`api-guide.zh-CN.html${location.hash}`);
})();
