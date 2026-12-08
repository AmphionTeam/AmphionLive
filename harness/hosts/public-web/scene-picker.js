// Scene menu styled from the supplied Scene dropdown design.
export const SCENES = [
      { id: 'general', title: 'General call', sub: 'Just talk',
        d: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11v1a6 6 0 0 0 12 0v-1M12 18v3' },
      { id: 'browse', title: 'Web Browsing', sub: 'Explore the 4Hz app by voice',
        d: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9s1.3-6.3 3.8-9z' },
      { id: 'game', title: 'Game', sub: 'Outrun the guards by voice',
        d: 'M7 8h10a4 4 0 0 1 4 4v1.5a3.5 3.5 0 0 1-6.3 2.1L14 15h-4l-.7.6A3.5 3.5 0 0 1 3 13.5V12a4 4 0 0 1 4-4zM8 10.5v3M6.5 12h3M15.5 11h.01M17.5 13h.01' },
      { id: 'coding', title: 'Web Coding', sub: 'Build your own with voice',
        d: 'M8 8l-4 4l4 4M16 8l4 4l-4 4M13.5 6l-3 12' },
      { id: 'restaurant', title: 'Restaurant Reception', sub: 'Book a table by phone',
        d: 'M6 3v6a3 3 0 0 0 6 0V3M9 3v18M17 21V3c-1.7 1-2.5 3-2.5 5.5V14H17' },
      { id: 'service', title: 'Customer Service', sub: 'Get help with an order',
        d: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14a2 2 0 0 1 2-2h1v6H6a2 2 0 0 1-2-2zM20 14a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2zM18 18v.5a2.5 2.5 0 0 1-2.5 2.5H13' }
    ];
const svg = d => '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>';
export function mountScenePicker(root, {select}) {
  let picked=null;
  root.classList.add('reference-picker');
  root.innerHTML='<button type="button" class="reference-trigger" aria-expanded="false" aria-controls="referenceSceneList"><span class="reference-tile"></span><span class="reference-value"><strong>Choose a Scene to start</strong><small></small></span><span class="reference-chevron">'+svg('M6 9l6 6l6-6')+'</span></button><div id="referenceSceneList" class="reference-options" role="group" aria-label="Scenes" hidden></div>';
  const trigger=root.querySelector('button'),list=root.querySelector('.reference-options');
  const caption=document.createElement('p');caption.className='reference-caption';
  document.querySelector('.chat-hero').append(caption);
  const hints=document.createElement('aside');hints.className='reference-hints';hints.hidden=true;
  hints.innerHTML='<h2>Voice Cloning</h2><p>Ask for a voice by name or number:</p><div class="reference-examples">“Use President A’s voice”<br>“Switch to the first voice on the list”<br>“Go back to your own voice”</div><div class="reference-voices">'+['Cute female voice','Low male voice','Anime character','Whisper','Actor A','President A','President B','President C','Vice President A'].map((name,i)=>'<span><b>'+(i+1)+'</b> '+name+'</span>').join('')+'</div>';
  document.querySelector('#view-ready').append(hints);
  function close(){list.hidden=true;trigger.setAttribute('aria-expanded','false');}
  function toggle(){list.hidden=!list.hidden;root.style.setProperty('--scene-menu-top',(trigger.getBoundingClientRect().bottom+8)+'px');trigger.setAttribute('aria-expanded',String(!list.hidden));}
  trigger.onclick=toggle;
  for(const scene of SCENES){
    const button=document.createElement('button');button.type='button';button.className='reference-option';
    button.innerHTML='<span class="reference-option-icon">'+svg(scene.d)+'</span><strong>'+scene.title+'</strong><small>'+scene.sub+'</small><span class="reference-check">'+svg('M5 12.5l4.5 4.5L19 7.5')+'</span>';
    button.onclick=()=>{
      if(select(scene.id)===false)return;
      picked=scene;close();
      trigger.querySelector('.reference-tile').innerHTML=svg(scene.d);
      trigger.querySelector('strong').textContent=scene.title;trigger.querySelector('small').textContent=scene.sub;
      trigger.classList.add('has-selection');
      for(const option of list.children)option.classList.toggle('selected',option===button);
      caption.textContent='Tap to start · '+scene.title;hints.hidden=scene.id!=='general';
      trigger.focus();
    };
    list.append(button);
  }
  document.addEventListener('click',event=>{if(!root.contains(event.target))close();});
  root.addEventListener('keydown',event=>{
    if(event.key==='Escape'){close();trigger.focus();}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();if(list.hidden)toggle();
      const buttons=[...list.children],index=buttons.indexOf(document.activeElement);
      buttons[index<0?(event.key==='ArrowDown'?0:buttons.length-1):(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
    }
  });
  return {ensurePicked(){if(picked)return true;toggle();return false;}};
}
