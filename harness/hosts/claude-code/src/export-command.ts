import type {DiagnosticLogger, HarnessUi} from '@amphionlive/core';
import {failureReason} from '@amphionlive/core/host-support';
import {DETAILS_HINT} from '@amphionlive/controller';
import {NotLiveCodeSessionError, listLiveCodeSessions, writeLiveCodeExport} from './export.js';
import type {ModLink} from './link.js';
import {liveCodeClaudeDir} from './session-log.js';

/** `/live export`: picks past sessions LiveCode talked in and writes their logs. */
export async function runExport(
  link: ModLink,
  ui: HarnessUi,
  options: {dataDir?: string; exportDir?: string; log?: DiagnosticLogger} = {}
): Promise<void> {
  let sessions: Awaited<ReturnType<typeof listLiveCodeSessions>>;
  try {
    sessions = await listLiveCodeSessions(options.dataDir ?? liveCodeClaudeDir());
  } catch (error) {
    ui.notify(`LiveCode export failed: ${failureReason(error)}`, 'error');
    return;
  }
  if (sessions.length === 0) {
    ui.notify('No LiveCode sessions to export.', 'info');
    return;
  }
  const labels = uniqueLabels(sessions);
  const picked = await link.request<number>({
    kind: 'select',
    title: 'Export a LiveCode session',
    options: ['all', ...labels],
  });
  if (picked < 0) return;
  const chosen = picked === 0 ? sessions : [sessions[picked - 1]].filter(Boolean);
  if (chosen.length === 0) return;
  const confirmed = await link.request<boolean>({
    kind: 'confirm',
    title: 'Export session log',
    message:
      picked === 0
        ? `Write the full LiveCode log for all ${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}?`
        : `Write the full LiveCode log for ${chosen[0].id}?`,
  });
  if (!confirmed) return;
  // One session that cannot be exported must not stop the others.
  const written: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const session of chosen) {
    try {
      written.push(await writeLiveCodeExport(session.path, options.exportDir));
    } catch (error) {
      if (error instanceof NotLiveCodeSessionError) {
        skipped.push(session.id);
      } else {
        failed.push(session.id);
        options.log?.(`export of ${session.path} failed: ${failureReason(error)}`);
      }
    }
  }
  ui.notify(exportSummary(written, skipped, failed), failed.length > 0 ? 'error' : 'info');
}

function exportSummary(written: string[], skipped: string[], failed: string[]): string {
  if (written.length + skipped.length + failed.length === 1) {
    if (written.length === 1) return `LiveCode log written to ${written[0]}`;
    if (skipped.length === 1) return `Nothing to export: ${skipped[0]} has no LiveCode voice.`;
    return `LiveCode export failed for ${failed[0]}.${DETAILS_HINT}`;
  }
  const parts: string[] = [];
  if (written.length > 0) parts.push(`LiveCode logs written:\n${written.join('\n')}`);
  if (skipped.length > 0) parts.push(`Skipped, no LiveCode voice:\n${skipped.join('\n')}`);
  if (failed.length > 0) parts.push(`Failed:\n${failed.join('\n')}${DETAILS_HINT}`);
  return parts.join('\n');
}

/** Picker labels, made unique so a choice names exactly one log. */
function uniqueLabels(sessions: Array<{label: string; path: string}>): string[] {
  const counts = new Map<string, number>();
  for (const {label} of sessions) counts.set(label, (counts.get(label) ?? 0) + 1);
  return sessions.map(({label, path}) =>
    (counts.get(label) ?? 0) > 1 ? `${label}  ${path}` : label
  );
}
