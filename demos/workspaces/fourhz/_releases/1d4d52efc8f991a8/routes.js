export function routeName(hash){return String(hash||'').replace(/^#?\/?/,'').split(/[/?]/)[0]||'home';}
