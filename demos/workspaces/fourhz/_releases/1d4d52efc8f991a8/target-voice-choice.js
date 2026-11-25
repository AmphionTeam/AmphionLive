export const voiceId=voice=>String(voice?.enrollment_id||voice?.id||'');

// Restore only a voice present in the current account/key's fresh response.
export function chooseTargetVoice(voices,{selected='',remembered='',total=voices.length}={}){
 const ids=voices.map(voiceId).filter(Boolean);
 if(ids.includes(selected))return selected;
 if(ids.includes(remembered))return remembered;
 return total===1&&ids.length===1?ids[0]:'';
}

function preferenceKey(user,key){
 return user?.id!=null&&!user.is_guest&&key?'fourhz.target-voice:'+JSON.stringify([String(user.id),String(key)]):null;
}
export function lastTargetVoice(user,key,storage=globalThis.localStorage){
 try{const name=preferenceKey(user,key);return name?storage?.getItem(name)||'':'';}catch{return '';}
}
export function rememberTargetVoice(user,key,id,storage=globalThis.localStorage){
 try{const name=preferenceKey(user,key);if(name&&id)storage?.setItem(name,String(id));}catch{}
}
