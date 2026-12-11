import type {DiagnosticLogger, HarnessUi} from '@amphionlive/core';
import {failureReason} from '@amphionlive/core/host-support';
import {detailsHint} from '@amphionlive/controller';
import {text} from './messages.js';
import {
  NotAmphionLiveSessionError,
  listAmphionLiveSessions,
  writeAmphionLiveExport,
} from './export.js';
import type {ModLink} from './link.js';
import {amphionLiveClaudeDir} from './session-log.js';

/** `/live export`: picks past sessions AmphionLive talked in and writes their logs. */
export async function runExport(
  link: ModLink,
  ui: HarnessUi,
  options: {dataDir?: string; exportDir?: string; log?: DiagnosticLogger} = {}
): Promise<void> {
  let sessions: Awaited<ReturnType<typeof listAmphionLiveSessions>>;
  try {
    sessions = await listAmphionLiveSessions(options.dataDir ?? amphionLiveClaudeDir());
  } catch (error) {
    ui.notify(text('export.failed', {reason: failureReason(error)}), 'error');
    return;
  }
  if (sessions.length === 0) {
    ui.notify(text('export.none'), 'info');
    return;
  }
  const labels = uniqueLabels(sessions);
  const picked = await link.request<number>({
    kind: 'select',
    title: text('export.pick'),
    options: [text('export.all'), ...labels],
  });
  if (picked < 0) return;
  const chosen = picked === 0 ? sessions : [sessions[picked - 1]].filter(Boolean);
  if (chosen.length === 0) return;
  const confirmed = await link.request<boolean>({
    kind: 'confirm',
    title: text('export.confirmTitle'),
    message:
      picked === 0
        ? text(sessions.length === 1 ? 'export.confirmAllOne' : 'export.confirmAllMany', {
            count: sessions.length,
          })
        : text('export.confirmOne', {id: chosen[0].id}),
  });
  if (!confirmed) return;
  // One session that cannot be exported must not stop the others.
  const written: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const session of chosen) {
    try {
      written.push(await writeAmphionLiveExport(session.path, options.exportDir));
    } catch (error) {
      if (error instanceof NotAmphionLiveSessionError) {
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
    if (written.length === 1) return text('export.written', {path: written[0]});
    if (skipped.length === 1) return text('export.skippedOne', {id: skipped[0]});
    return text('export.failedOne', {id: failed[0], details: detailsHint()});
  }
  const parts: string[] = [];
  if (written.length > 0) parts.push(`${text('export.writtenMany')}\n${written.join('\n')}`);
  if (skipped.length > 0) parts.push(`${text('export.skippedMany')}\n${skipped.join('\n')}`);
  if (failed.length > 0) {
    parts.push(`${text('export.failedMany')}\n${failed.join('\n')}${detailsHint()}`);
  }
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
