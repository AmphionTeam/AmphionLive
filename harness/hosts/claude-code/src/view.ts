// The voice session in Claude Code: a status line above the prompt, and transcript lines.
import type {Caption, ExchangeLine, LiveState, LiveStatus} from '@amphionlive/core';
import {text} from './messages.js';

const LEVEL_GLYPHS = '▁▂▃▄▅▆▇█';
const MAX_REASON_CHARS = 80;
const MAX_CAPTION_CHARS = 80;
const ROLE_GLYPHS = {user: '›', assistant: '✦'} as const;

const STATE_VIEWS: Record<LiveState, {mark: string; meter?: boolean}> = {
  connecting: {mark: '◌'},
  listening: {mark: '●', meter: true},
  hearing: {mark: '●', meter: true},
  speaking: {mark: '●', meter: true},
  approval: {mark: '●', meter: true},
  stopping: {mark: '◌'},
  devices: {mark: '◌'},
  ended: {mark: '○'},
  unavailable: {mark: '✕'},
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
 * AmphionLive's status line, drawn just above the prompt
 * (`● AmphionLive listening ▃ · › fix the tests`):
 * a state mark and word, one level meter for whichever side is audible, what
 * the person can do, and the speech in progress. Null when voice is off.
 */
export function footerText(view: FooterView): string | null {
  const {status, standby, levels, caption} = view;
  if (!status) {
    if (!standby) return null;
    return text(standby.talk ? 'standbyTalk' : 'standby');
  }
  const state = STATE_VIEWS[status.state];
  let head = `${state.mark} AmphionLive ${text(`state.${status.state}`)}`;
  const unheard = status.muted || status.talk === 'idle';
  // An unheard microphone still reports levels; its meter would suggest it is heard.
  if (state.meter && levels && !(unheard && status.state !== 'speaking')) {
    head += ` ${LEVEL_GLYPHS[status.state === 'speaking' ? levels.speaker : levels.microphone]}`;
  }
  const parts = [head];
  if (status.muted) parts.push(text('micMuted'), text('unmuteHint'));
  else if (state.meter && !status.talk) parts.push(text('muteHint'));
  if (status.talk === 'idle' && !status.muted) parts.push(text('liveTalk'));
  if (status.talk === 'held' || status.talk === 'turn') parts.push(text('talking'));
  if (status.draft) parts.push(text('draftWaiting'));
  if (status.working) parts.push(text('working'));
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
