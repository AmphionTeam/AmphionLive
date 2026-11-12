import {truncateToWidth, visibleWidth, wrapTextWithAnsi} from '@earendil-works/pi-tui';
import type {
  ApprovalView,
  Caption,
  ExchangeLine,
  LineEcho,
  LiveState,
  LiveStatus,
  SessionMark,
  TranscriptEntry,
} from '@amphionlive/core';

/** The slice of Pi's theme the views use; tests pass an identity theme. */
export interface Paint {
  fg(color: PaintColor, text: string): string;
  bold(text: string): string;
}

export type PaintColor =
  | 'accent'
  | 'success'
  | 'warning'
  | 'error'
  | 'muted'
  | 'dim'
  | 'text'
  | 'borderMuted';

export const PLAIN: Paint = {fg: (_color, text) => text, bold: text => text};

const LEVEL_GLYPHS = '▁▂▃▄▅▆▇█';
const MAX_REASON_CHARS = 48;
const CAPTION_LINES = 2;
const SUMMARY_LINES = 2;
const ROLE_GLYPHS = {user: '›', assistant: '✦'} as const;
const ECHO_NOTES: Record<LineEcho, string> = {
  request: 'sent to Pi',
  result: 'read aloud',
  filler: 'filler',
};

const STATE_VIEWS: Record<
  LiveState,
  {mark: string; color: PaintColor; label?: string; meter?: boolean}
> = {
  connecting: {mark: '○', color: 'dim', label: 'connecting…'},
  listening: {mark: '●', color: 'accent', meter: true},
  hearing: {mark: '●', color: 'accent', label: 'hearing', meter: true},
  speaking: {mark: '●', color: 'success', label: 'speaking', meter: true},
  approval: {mark: '▲', color: 'warning', label: 'approval', meter: true},
  stopping: {mark: '○', color: 'dim', label: 'stopping…'},
  devices: {mark: '○', color: 'dim', label: 'choosing devices'},
  ended: {mark: '○', color: 'dim', label: 'ended'},
  unavailable: {mark: '✕', color: 'error', label: 'unavailable'},
};

export interface Levels {
  microphone: number;
  speaker: number;
}

/** Maps a 0..1 peak onto a meter glyph index; sqrt favors quiet speech. */
export function quantizeLevel(peak: number): number {
  return Math.round(Math.sqrt(Math.max(0, Math.min(1, peak))) * (LEVEL_GLYPHS.length - 1));
}

/**
 * One short footer line: a state mark, one level meter for whichever side is
 * audible, a word, and the voice model. Live speech belongs to the caption, not
 * here. `talkKey` names the push-to-talk key in the hint.
 */
export function statusLine(
  status: LiveStatus,
  levels: Levels | null,
  paint: Paint,
  talkKey = 'F8',
  model?: string
): string {
  const view = STATE_VIEWS[status.state];
  const parts = [`${paint.fg(view.color, view.mark)} LiveCode`];
  const unheard = status.muted || status.talk === 'idle';
  // An unheard microphone still reports levels; its meter would suggest it is heard.
  if (view.meter && levels && !(unheard && status.state !== 'speaking')) {
    const level = status.state === 'speaking' ? levels.speaker : levels.microphone;
    parts[0] += ` ${paint.fg(view.color, LEVEL_GLYPHS[level])}`;
  }
  if (view.label) parts[0] += ` ${paint.fg(view.color, view.label)}`;
  if (model) parts.push(paint.fg('muted', model));
  if (status.muted) parts.push(paint.fg('warning', 'mic muted'));
  if (status.talk === 'idle' && !status.muted)
    parts.push(paint.fg('dim', `hold ${talkKey} to talk`));
  if (status.talk === 'held') parts.push(paint.fg('accent', 'talking'));
  if (status.talk === 'turn') parts.push(paint.fg('accent', `talking · ${talkKey} to stop`));
  if (status.draft) parts.push(paint.fg('warning', 'draft in the editor · Enter to send'));
  if (status.working) parts.push(paint.fg('dim', 'working'));
  if (status.reason) parts.push(paint.fg('dim', shorten(status.reason, MAX_REASON_CHARS)));
  return parts.join(paint.fg('dim', ' · '));
}

/** The footer while voice is off but connects when the agent has something to say. */
export function standbyLine(paint: Paint, talkKey?: string): string {
  const parts = [`${paint.fg('dim', '○')} LiveCode ${paint.fg('dim', 'standby')}`];
  if (talkKey) parts.push(paint.fg('dim', `${talkKey} to talk`));
  return parts.join(paint.fg('dim', ' · '));
}

/** The tail of live speech, at most two lines, under a role glyph. */
export function captionLines(caption: Caption, width: number, paint: Paint): string[] {
  const text = oneLine(caption.text);
  const body = Math.max(8, width - 4);
  let lines = wrapTextWithAnsi(text, body);
  if (lines.length > CAPTION_LINES) {
    lines = lines.slice(-CAPTION_LINES);
    lines[0] = `…${truncateToWidth(lines[0], body - 1, '')}`;
  }
  const color: PaintColor = caption.role === 'user' ? 'text' : 'muted';
  return lines.map((line, index) =>
    truncateToWidth(
      `${index === 0 ? ` ${roleGlyph(caption.role, paint)} ` : '   '}${paint.fg(color, line)}`,
      width
    )
  );
}

/** A bordered card naming the action, its risk, the spoken answers, and time left. */
export function approvalLines(
  approval: ApprovalView,
  width: number,
  now: number,
  paint: Paint
): string[] {
  const inner = Math.max(16, width - 4);
  const border = (text: string) => paint.fg('warning', text);
  const row = (text: string) =>
    `${border('│')} ${text}${' '.repeat(Math.max(0, inner - visibleWidth(text)))} ${border('│')}`;

  const heading = truncateToWidth(` ▲ Approval needed · ${oneLine(approval.riskCategory)} `, inner);
  const lines = [
    border(`╭─${paint.bold(heading)}${'─'.repeat(inner + 1 - visibleWidth(heading))}╮`),
    row(truncateToWidth(paint.bold(oneLine(approval.title)), inner)),
  ];
  const summary = wrapTextWithAnsi(oneLine(approval.summary), inner);
  if (summary.length > SUMMARY_LINES) {
    summary.length = SUMMARY_LINES;
    summary[SUMMARY_LINES - 1] = `${truncateToWidth(summary[SUMMARY_LINES - 1], inner - 1, '')}…`;
  }
  for (const line of summary) lines.push(row(paint.fg('muted', line)));

  const hint = `Say "${approval.approveWord}" or "${approval.denyWord}"`;
  const left =
    approval.expiresAt === undefined ? '' : formatClock(Math.max(0, approval.expiresAt - now));
  const gap = Math.max(1, inner - visibleWidth(hint) - visibleWidth(left));
  lines.push(row(`${paint.fg('text', hint)}${' '.repeat(gap)}${paint.fg('dim', left)}`.trimEnd()));
  lines.push(border(`╰${'─'.repeat(inner + 2)}╯`));
  return lines;
}

/**
 * A settled round under a thin accent rule. Lines that only repeat the harness
 * transcript appear when the entry is expanded.
 */
export function exchangeLines(
  lines: ExchangeLine[],
  width: number,
  expanded: boolean,
  paint: Paint
): string[] {
  const rule = paint.fg('accent', '▎');
  const body = Math.max(8, width - 4);
  const rendered: string[] = [];
  for (const line of lines) {
    if (line.echo && !expanded) continue;
    const color: PaintColor = line.echo ? 'dim' : line.role === 'user' ? 'text' : 'muted';
    const note = line.echo ? paint.fg('dim', ` (${ECHO_NOTES[line.echo]})`) : '';
    const wrapped = wrapTextWithAnsi(`${paint.fg(color, line.text.trim())}${note}`, body);
    wrapped.forEach((part, index) => {
      rendered.push(`${rule}${index === 0 ? ` ${roleGlyph(line.role, paint)} ` : '   '}${part}`);
    });
  }
  return rendered;
}

/** A faint full-width divider where a voice session began or ended. */
export function markLine(mark: SessionMark, width: number, paint: Paint): string {
  const label =
    mark.kind === 'started'
      ? ` ✦ LiveCode on · ${formatTime(mark.at)} `
      : ` ✦ LiveCode off · ${formatDuration(mark.durationMs)} · ${mark.exchanges} ${mark.exchanges === 1 ? 'exchange' : 'exchanges'}${mark.reason ? ` · ${mark.reason}` : ''} `;
  const fill = Math.max(0, width - visibleWidth(label) - 3);
  return paint.fg(
    'borderMuted',
    `───${truncateToWidth(label, Math.max(0, width - 3), '')}${'─'.repeat(fill)}`
  );
}

/** Renders entries written before exchanges replaced single turns. */
export function legacyTurnLines(
  role: TranscriptEntry['role'],
  text: string,
  width: number,
  paint: Paint
): string[] {
  return exchangeLines([{role, text}], width, true, paint);
}

function roleGlyph(role: TranscriptEntry['role'], paint: Paint): string {
  return paint.fg(role === 'user' ? 'accent' : 'success', ROLE_GLYPHS[role]);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function shorten(text: string, max: number): string {
  const line = oneLine(text);
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function formatClock(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
