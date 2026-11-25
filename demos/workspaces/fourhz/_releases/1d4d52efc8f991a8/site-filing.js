const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function siteFilingMarkup(config=globalThis.FOURHZ_CONFIG) {
 const registration=config?.icpRegistration;
 if(!registration)return '';
 return `<a class="fh-site-filing" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">${escapeHtml(registration)}</a>`;
}
