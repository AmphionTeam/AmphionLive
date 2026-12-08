// The scene picker lists these voices in every language; execute them in the host, without opening another scene.
export const LISTED_VOICES = [
  ['cute-female', 'Cute female voice', '可爱女声'], ['low-male', 'Low male voice', '低沉男声'],
  ['anime-character', 'Anime character', '动漫角色'], ['whisper', 'Whisper', '耳语'],
  ['actor-a', 'Actor A', '演员 A'], ['president-a', 'President A', '总统 A'],
  ['president-b', 'President B', '总统 B'], ['president-c', 'President C', '总统 C'],
  ['vice-president-a', 'Vice President A', '副总统 A'],
];
export const LISTED_VOICE_TOOL = {name: 'use_voice',
  description: 'Change the assistant voice on this call, in any scene and any conversation language. '
    + 'When the user asks in ANY language for a listed voice by name, translated name, description or list position, '
    + 'call this tool once with its English name. List: '
    + LISTED_VOICES.map((v, i) => `${i + 1} ${v[1]} (${v[2]})`).join(', ')
    + '. Do not delegate voice changes or claim a listed voice is unavailable without trying this tool. '
    + 'Keep speaking the current conversation language: changing voice does not change language. '
    + 'To restore your own voice use change_setting with name voice and value default.',
  parameters: {type: 'object', additionalProperties: false, required: ['voice'], properties: {
    voice: {type: 'string', enum: LISTED_VOICES.map(v => v[1])}}}};
export function listedVoice(value) {
  const key = String(value ?? '').toLowerCase().replace(/[\s’'_-]/g, '');
  return LISTED_VOICES.find(v => v.some(name => name.toLowerCase().replace(/[\s’'_-]/g, '') === key))
    ?? (/^[1-9]$/.test(key) ? LISTED_VOICES[Number(key) - 1] : undefined);
}
export async function listedVoiceClip(value, request = fetch) {
  const voice = listedVoice(value);
  if (!voice) throw new Error('Choose a voice from the numbered list.');
  const response = await request(new URL(`voice-samples/${voice[0]}.mp3`, import.meta.url));
  if (!response.ok) throw new Error(`The sample for ${voice[1]} could not be loaded (${response.status}).`);
  return {ok: true, voice: voice[1], voice_clip: await response.blob()};
}
