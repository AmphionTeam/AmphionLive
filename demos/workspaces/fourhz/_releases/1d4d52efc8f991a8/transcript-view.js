import {transcriptParagraphs,receivedTime} from './transcript-layout.js';
// Preserve turn nodes even when a late speaker correction moves one to another paragraph.
export function renderTurns(container,session,emptyText,receivedLabel='Received at'){
 const follow=container.scrollHeight-container.scrollTop-container.clientHeight<48;
 const groups=transcriptParagraphs(session),doc=container.ownerDocument;
 const turns=new Map([...container.querySelectorAll('[data-turn]')].map(n=>[n.dataset.turn,n]));
 const paragraphs=new Map([...container.querySelectorAll('[data-paragraph]')].map(n=>[n.dataset.paragraph,n]));
 const live=['recording','finishing'].includes(session.status);
 const finalKey=groups.at(-1)?.parts.at(-1)?.turn.turn_order;
 let placeholder=container.querySelector('[data-placeholder]');
 if(groups.length)placeholder?.remove();
 else{if(!placeholder){placeholder=doc.createElement('p');placeholder.dataset.placeholder='';placeholder.className='trial-empty';container.append(placeholder);}placeholder.textContent=emptyText;}
 for(const [index,group] of groups.entries()){
  let paragraph=paragraphs.get(String(group.key));
  if(!paragraph){paragraph=doc.createElement('p');paragraph.dataset.paragraph=String(group.key);paragraph.className='trial-paragraph';paragraph.dir='auto';const label=doc.createElement('span');label.className='trial-speaker';paragraph.append(label);}
  if(container.children[index]!==paragraph)container.insertBefore(paragraph,container.children[index]||null);
  const label=paragraph.firstChild,time=receivedTime(group.parts[0].turn.received_ms),heading=[time?receivedLabel+' '+time:'',group.label].filter(Boolean).join(' · ');label.hidden=!heading;if(label.textContent!==heading)label.textContent=heading;
  for(const [partIndex,part] of group.parts.entries()){
   const key=String(part.turn.turn_order);let node=turns.get(key);
   if(!node){node=doc.createElement('span');node.dataset.turn=key;node.append(doc.createTextNode(''));}
   if(paragraph.children[partIndex+1]!==node)paragraph.insertBefore(node,paragraph.children[partIndex+1]||null);
   node.className='trial-turn'+(!part.turn.end_of_turn?' partial':'')+(live&&!part.turn.end_of_turn&&part.turn.turn_order===finalKey?' current':'');
   if(node.firstChild.nodeValue!==part.text)node.firstChild.nodeValue=part.text;
  }
 }
 // Remove obsolete groups and nodes only after all moves are complete.
 const groupKeys=new Set(groups.map(g=>String(g.key)));
 for(const node of [...container.children])if(node.dataset.paragraph!=null&&!groupKeys.has(node.dataset.paragraph))node.remove();
 for(const group of groups){const paragraph=container.querySelector(`[data-paragraph="${group.key}"]`),keys=new Set(group.parts.map(p=>String(p.turn.turn_order)));for(const node of [...paragraph.children])if(node.dataset.turn!=null&&!keys.has(node.dataset.turn))node.remove();}
 if(follow)container.scrollTop=container.scrollHeight;
}
