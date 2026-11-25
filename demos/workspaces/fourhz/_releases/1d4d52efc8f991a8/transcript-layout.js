// Protocol turns are revisions, not document paragraphs. Keep the original words.
export const turnText=turn=>turn.transcript||turn.utterance||'';
const paragraphPauseSamples=16000;
export function textSeparator(left,right){
 if(!left||!right||/\s$/u.test(left)||/^\s/u.test(right)||/^[,.;:!?，。！？、；：）)\]}]/u.test(right))return '';
 if(/[\p{Script=Han}，。！？、；：]$/u.test(left)&&/^\p{Script=Han}/u.test(right))return '';
 return ' ';
}
export function transcriptParagraphs(session){
 const paragraphs=[];
 for(const turn of Object.values(session.turns).sort((a,b)=>a.turn_order-b.turn_order)){
  const text=turnText(turn);if(!text)continue;
  let paragraph=paragraphs.at(-1);const speaker=turn.speaker_label||'';
  // Received time is a frontend session clock, never a speech/audio timestamp.
  const longSentence=paragraph&&paragraph.text.length>=280&&paragraph.parts.at(-1).turn.end_of_turn&&/[.!?。！？][”’"']?\s*$/u.test(paragraph.text);
  const previous=paragraph?.parts.at(-1)?.turn,pauseBreak=previous?.end_of_turn&&Number.isFinite(previous.end_sample)&&Number.isFinite(turn.start_sample)&&turn.start_sample-previous.end_sample>=paragraphPauseSamples;
  if(!paragraph||paragraph.speaker!==speaker||longSentence||pauseBreak){paragraph={key:turn.turn_order,speaker,label:speaker?(session.names[speaker]||turn.fourhz_speaker_name||speaker):'',parts:[],text:''};paragraphs.push(paragraph);}
  const prefix=textSeparator(paragraph.text,text);paragraph.parts.push({turn,text:prefix+text});paragraph.text+=prefix+text;
 }
 return paragraphs;
}
export function receivedTime(ms){if(!Number.isFinite(ms)||ms<0)return '';const total=Math.floor(ms/1000),minutes=Math.floor(total/60);return String(minutes).padStart(2,'0')+':'+String(total%60).padStart(2,'0');}
export const transcriptText=session=>transcriptParagraphs(session).map(p=>p.text).join('\n\n');
