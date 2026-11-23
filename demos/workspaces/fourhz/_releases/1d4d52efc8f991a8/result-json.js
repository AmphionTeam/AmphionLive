const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function highlightJSON(value){
 const json=JSON.stringify(value,null,2)??'null';
 const tokens=/"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
 let html='',offset=0;
 for(const match of json.matchAll(tokens)){
  html+=escape(json.slice(offset,match.index));const token=match[0];
  const type=token.startsWith('"')?(/^\s*:/.test(json.slice(match.index+token.length))?'key':'string'):/^(true|false|null)$/.test(token)?'literal':'number';
  html+=`<span class="pg-json-${type}">${escape(token)}</span>`;offset=match.index+token.length;
 }
 return html+escape(json.slice(offset));
}
