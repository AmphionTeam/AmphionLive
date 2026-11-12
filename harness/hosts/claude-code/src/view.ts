// The voice session in Claude Code: a line of the prompt footer, and transcript lines.
import type {Caption, ExchangeLine, LiveState, LiveStatus} from '@amphionlive/core';

const LEVEL_GLYPHS = '▁▂▃▄▅▆▇█';
const MAX_REASON_CHARS = 80;
const MAX_CAPTION_CHARS = 80;
const ROLE_GLYPHS = {user: '›', assistant: '✦'} as const;

const STATE_VIEWS: Record<LiveState, {mark: string; label: string; meter?: boolean}> = {
  connecting: {mark: '◌', label: 'connecting…'},
  listening: {mark: '●', label: 'listening', meter: true},
  hearing: {mark: '●', label: 'hearing you', meter: true},
  speaking: {mark: '●', label: 'speaking', meter: true},
  approval: {mark: '●', label: 'listening', meter: true},
  stopping: {mark: '◌', label: 'stopping…'},
  devices: {mark: '◌', label: 'choosing devices'},
  ended: {mark: '○', label: 'ended'},
  unavailable: {mark: '✕', label: 'unavailable'},
};

export interface Levels {
  microphone: number;
  speaker: number;
}

/** Maps a 0..1 peak onto a meter glyph index; sqrt favors quiet speech. */
export function quantizeLevel(peak: number): number {
  return Math.round(Math.sqrt(Math.max(0, Math.min(1, peak))) * (LEVEL_GLYPHS.length - 1));
}

/** What the footer shows: a running session, or voice standing by, and the live caption. */
export interface FooterView {
  status?: LiveStatus;
  /** Voice is off but connects when needed; `talk` while push-to-talk is on. */
  standby?: {talk: boolean};
  levels: Levels | null;
  caption: Caption | null;
}

/**
 * LiveCode's part of the prompt footer, one line after the engine's own items
 * (`⏵⏵ auto mode on · 1 shell · ● LiveCode listening ▃ · › fix the tests`):
 * a state mark and word, one level meter for whichever side is audible, what
 * the person can do, and the speech in progress. Null when voice is off.
 */
export function footerText(view: FooterView): string | null {
  const {status, standby, levels, caption} = view;
  if (!status) {
    if (!standby) return null;
    return standby.talk ? '○ LiveCode standby · /live talk to talk' : '○ LiveCode standby';
  }
  const state = STATE_VIEWS[status.state];
  let head = `${state.mark} LiveCode ${state.label}`;
  const unheard = status.muted || status.talk === 'idle';
  // An unheard microphone still reports levels; its meter would suggest it is heard.
  if (state.meter && levels && !(unheard && status.state !== 'speaking')) {
    head += ` ${LEVEL_GLYPHS[status.state === 'speaking' ? levels.speaker : levels.microphone]}`;
  }
  const parts = [head];
  if (status.muted) parts.push('mic muted');
  if (status.talk === 'idle' && !status.muted) parts.push('/live talk to talk');
  if (status.talk === 'held' || status.talk === 'turn') parts.push('talking');
  if (status.draft) parts.push('draft in the prompt · Enter to send');
  if (status.working) parts.push('Claude working');
  if (status.reason) parts.push(shorten(status.reason, MAX_REASON_CHARS));
  const live = status.state !== 'ended' && status.state !== 'unavailable';
  if (live && caption?.text.trim()) {
    parts.push(`${ROLE_GLYPHS[caption.role]} ${shorten(caption.text, MAX_CAPTION_CHARS)}`);
  }
  return parts.join(' · ');
}

/**
 * A settled round of conversation as transcript lines, one per turn: what the
 * voice said as it was said, what the person said after `› `. Lines that only
 * repeat what Claude Code already shows are left out.
 */
export function exchangeLines(lines: readonly ExchangeLine[]): string[] {
  return lines
    .filter(line => !line.echo)
    .map(line => (line.role === 'user' ? `› ${oneLine(line.text)}` : oneLine(line.text)));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function shorten(text: string, max: number): string {
  const line = oneLine(text);
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
