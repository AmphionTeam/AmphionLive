// Small peripheral illustrations; device buttons reveal a brief playful motion.
const objects={
 stars:`<path class="vw-faint" d="m18 101 36-47 51 25 39-52 34 45"/><g class="vw-stars"><path d="M54 46v16m-8-8h16M144 19v16m-8-8h16M178 66v12m-6-6h12"/><circle cx="18" cy="101" r="2"/><circle cx="105" cy="79" r="3"/><circle cx="25" cy="26" r="1"/><circle cx="83" cy="20" r="1"/><circle cx="158" cy="112" r="1.5"/><circle cx="77" cy="116" r="1.5"/></g>`,
 glasses:`<path d="m25 62 8-23 37-15 64 10 38 29M37 52l30-20 62 9 31 20M22 61l59 5 8 10 18-1 9-8 61-6-8 30-47 3-10-18M81 66l-4 28-47-4-8-29M37 64l5 18 25 2M128 75l28-2"/><circle class="vw-light" cx="166" cy="66" r="2.5"/><path class="vw-faint" d="M175 48q18 20 0 40m7-49q26 29 0 57"/>`,
 vr:`<path class="vw-faint" d="M48 53C45 8 147 7 151 51M58 49C57 24 138 22 141 48"/><path d="m32 48 24-10 108 7 13 12v38l-15 9-44-4-13-12-14 12-48-4-11-12zM32 48l17 13 128-4M49 61v36M58 72l30 1m32 0 36-1"/><path class="vw-light" d="M90 49h30"/>`,
 robot:`<path d="M100 35V23m-5 0h10M53 55l17-17h64l15 17v49l-17 14H69l-16-14zM53 55h96M68 66h66v30H68zM53 72H43v21h10m96-21h10v21h-10M82 118v8h36v-8"/><g class="vw-light"><path d="M90 91h20"/><circle cx="100" cy="19" r="3"/></g><path class="vw-faint" d="m36 108-14 9m143-9 15 9M21 55l-7-7m164 7 7-7"/>`,
 car:`<path class="vw-faint" d="m25 126 30-47m120 47-29-47M97 128l4-15m4-14 3-13"/><path d="m39 84 23-9 18-26 51-1 27 26 13 9v24h-15m-23 0H76m-23 0H39V84M65 75h87M79 52l-9 21m57-22 19 22M43 88h21m80-1h21"/><ellipse cx="65" cy="106" rx="11" ry="13"/><ellipse cx="145" cy="106" rx="11" ry="13"/><path class="vw-light" d="M99 44v-6h17v6M96 29q11-8 22 0m-30-7q19-16 38 0"/>`,
 recording:`<path d="m57 24 84-6 12 10v91l-13 8-83-7zM57 24l13 9 83-5M70 33v87M140 127v-8M81 46l49-3v38l-49 3zM82 98h28m-28 7h21"/><g class="vw-light"><circle cx="124" cy="104" r="4"/></g>`,
 camera:`<path d="m27 58 16-12 28 1 8-16 36-2 13 16 35 2 15 13v51l-18 9-117-3-16-13zM27 58l17 11 134-9M44 69v48M71 47l12 12 45-1M79 31l10 12 38 2M147 76h15"/><ellipse cx="107" cy="88" rx="27" ry="25"/><ellipse cx="107" cy="88" rx="17" ry="16"/><path class="vw-light" d="M100 78q12-7 18 5"/><circle class="vw-light" cx="57" cy="81" r="3"/>`,
};
const surfaces={
 glasses:'<path d="m22 61 59 5-4 28-47-4zm94 6 61-6-8 30-47 3z"/>',
 vr:'<path d="m49 61 128-4v38l-15 9-44-4-13-12-14 12-42-3z"/>',
 robot:'<path d="M53 55h96v49l-17 14H69l-16-14z"/><path d="m53 55 17-17h64l15 17z"/>',
 car:'<path d="m39 84 23-9h96l13 9v23H39zm31-11 9-21 48-1 19 22z"/>',
 recording:'<path d="m70 33 83-5v91l-13 8-70-7z"/>',
 camera:'<path d="m44 69 134-9v51l-18 9-116-3z"/>',
};
const details={
 glasses:'<path class="vw-lens-scan" d="m39 69 31 3m60 2 29-3"/>',
 vr:'<path class="vw-lens-scan" d="M60 83h26m37-1 30-1"/>',
 robot:'<path class="vw-eyes" d="M82 76v9m36-9v9"/>',
 car:'<g class="vw-radar"><path d="M91 25q17-13 34 0m-42-9q25-23 50 0"/></g>',
 recording:'<g class="vw-meter"><path d="M86 60v12m10-18v24m10-20v16m10-23v24m10-17v13"/></g>',
 camera:'<g class="vw-aperture"><path d="m107 73 13 7-2 15-13 8-13-7 2-15zM107 73l-2 30m15-23-28 16m26-1-24-14"/></g>',
};
export function voiceWorld(kind){
 if(!objects[kind])return '';
 const zh=globalThis.document?.documentElement?.lang==='zh-CN';
 const names={glasses:['点亮小眼镜','Light up the little glasses'],vr:['转动小头显','Turn the little headset'],robot:['唤醒小机器人','Wake the little robot'],car:['启动小汽车','Start the little car'],recording:['点亮录音卡','Light up the recording card'],camera:['按下小相机快门','Click the little camera']};
 const tag=kind==='stars'?'div':'button';
 return `<${tag} class="voice-world vw-${kind}" ${kind==='stars'?'aria-hidden="true"':`type="button" data-voice-toy="${kind}" aria-label="${names[kind][zh?0:1]}"`}><svg viewBox="0 0 200 145" fill="none"><g class="vw-object"><g class="vw-surface">${surfaces[kind]||''}</g>${objects[kind]}<g class="vw-detail">${details[kind]||''}</g></g></svg></${tag}>`;
}

// Abstract capability diagrams complement the hero's narrative demos without repeating them.
export function capabilitySketch(kind,locale='en'){
 let art='';
 if(kind==='target'){
  const inputs=Array.from({length:4},(_,i)=>{const y=52+i*44,bend=i%2===0?-25:25;return `M38 ${y}C76 ${y+bend} 98 ${y-bend} 132 ${y}S208 ${112+i*12} 264 130`;});
  const output='M310 130C326 113 334 117 350 130S402 153 429 130S455 120 480 130';
  art=`<defs><linearGradient id="hs-filter-glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ffffff" stop-opacity=".5"/><stop offset=".48" stop-color="#9baac0" stop-opacity=".12"/><stop offset="1" stop-color="#eaf0f8" stop-opacity=".25"/></linearGradient></defs>
   <g class="hs-filter-shell"><rect class="hs-filter-back" x="226" y="37" width="64" height="182" rx="30"/><rect class="hs-filter-mid" x="236" y="30" width="64" height="182" rx="30"/><rect class="hs-filter-front" x="246" y="23" width="64" height="182" rx="30"/><path class="hs-filter-rim" d="M278 30c14 0 25 11 25 25v118c0 14-11 25-25 25"/>
   ${Array.from({length:8},(_,i)=>`<path class="hs-filter-slot" d="M256 ${60+i*17}h42"/>`).join('')}
   <path class="hs-filter-sweep" d="M256 62h42"/>
   <circle class="hs-filter-port" cx="278" cy="130" r="13"/><path class="hs-filter-pass" d="m272 130 4 4 8-9"/></g>
   ${[0,1,2,3].map(i=>`<g class="hs-person${i===0?' is-selected':''}" transform="translate(20 ${52+i*44})"><circle class="hs-person-disc" r="10"/><circle class="hs-person-head" cy="-3" r="3.5"/><path d="M-6 6c0-7 12-7 12 0"/></g><g class="hs-route${i===0?' is-selected':''}" data-route="${i}" style="--route:${i}"><path class="hs-thread" d="${inputs[i]}"/><path class="hs-input-flow" pathLength="100" d="${inputs[i]}"/><path class="hs-output" d="${output}"/><path class="hs-output-flow" pathLength="100" d="${output}"/></g>`).join('')}
   <circle class="hs-output-halo" cx="480" cy="130" r="15"/><circle class="hs-node" cx="480" cy="130" r="5"/>
   <text class="hs-diagram-label" data-sample-output-label x="264" y="238" text-anchor="middle">${locale==='zh-CN'?'只听选中的声音':'Only the selected voice'}</text>`;
 }else if(kind==='emotion'){
  art=`${[0,1,2,3].map(i=>`<path class="hs-ribbon" style="--line:${i}" d="M18 ${135+i*12} C72 ${145+i*12} 104 ${18+i*21} 164 ${64+i*18} S245 ${223-i*14} 300 ${151-i*16} 375 ${25+i*21} 420 ${83+i*17} 474 ${151+i*10} 506 ${110+i*13}"/>`).join('')}${[[74,43,'Joy','喜悦'],[232,195,'Calm','平静'],[368,36,'Frustration','沮丧']].map(([x,y,en,zh],i)=>`<g transform="translate(${x} ${y})"><g class="hs-emotion-tag" data-emotion-tag="${[0,2,1][i]}" style="--tag:${i}"><rect x="-8" y="-17" width="${i===2?112:72}" height="32" rx="16"/><circle cx="7" cy="-1" r="3"/><text x="18" y="4">${locale==='zh-CN'?zh:en}</text></g></g>`).join('')}<g class="hs-equalizer">${Array.from({length:31},(_,i)=>{const h=8+Math.sin(i*.72)**2*24;return `<path style="--line:${i}" d="M${104+i*10} ${225-h/2}v${h}"/>`;}).join('')}</g>`;
 }else{
  art=`<g class="hs-inspect-card"><rect x="128" y="64" width="208" height="136" rx="18"/><path class="hs-card-top" d="M148 85h26m6 0h12"/>
   ${[18,34,52,30,64,44,24,38,18].map((h,i)=>`<rect class="hs-audio-block" style="--line:${i}" x="${153+i*17}" y="${137-h/2}" width="7" height="${h}" rx="3.5"/>`).join('')}
   <path class="hs-card-scan" d="M148 103v67"/><path class="hs-card-top" d="M150 181h58m8 0h15"/></g>
   <g class="hs-inspect-lens"><path class="hs-lens-handle" d="m353 159 38 38"/><circle class="hs-lens-glass" cx="325" cy="131" r="46"/><circle class="hs-lens-ring" cx="325" cy="131" r="37"/><text x="325" y="139" text-anchor="middle">AI</text></g>`;
 }
 const scene=kind==='target'?'focus':kind;
 return `<div class="hc-signal-art hs-${kind}" ${kind==='target'?'':`data-sample-illustration="${scene}"`} data-speaker="0" data-mode="solo" data-feeling="0" data-source="human" data-locale="${locale}"><svg viewBox="${kind==='detect'?'80 35 340 190':'0 0 520 260'}" fill="none" aria-hidden="true">${art}</svg></div>`;
}
