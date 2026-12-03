/**
 * What `/live remember` says. These notices land in the DSH session log, which stays English
 * whatever the interface language (docs/design/interface-language.md), so they take the
 * shared controller's English strings; only the list of switches differs.
 */
import {CONTROLLER_MESSAGES} from '@amphionlive/controller';
import {formatMessage, translator} from '@amphionlive/core/locale';

const REMEMBER_ON =
  'AmphionLive keeps its switches (ptt, text, record and the pet or plain mode) across {product} restarts, in {path}.';

const shared = translator(CONTROLLER_MESSAGES, 'en');

type Key =
  | 'remember.on'
  | 'remember.off'
  | 'remember.reportOn'
  | 'remember.reportOff'
  | 'persist.failed';

/** DSH's `/live remember` notices, in English like the rest of the session log. */
export function rememberText(key: Key, params?: Record<string, unknown>): string {
  return key === 'remember.on' ? formatMessage(REMEMBER_ON, params) : shared(key, params);
}
