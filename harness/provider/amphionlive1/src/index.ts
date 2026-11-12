/**
 * The experimental full-duplex frontend: FlexiSLM, in delegation and Q&A mode. It becomes
 * selectable through `frontend.provider` once {@link registerLabFrontends} has run; the
 * controller runs it before it builds a frontend.
 */
import {registerFrontend} from '@amphionlive/provider-realtime';
import {FlexiSlmDuplexFrontend} from './flexislm.js';

let registered = false;

/** Makes the lab frontends selectable by name; later calls do nothing. */
export function registerLabFrontends(): void {
  if (registered) return;
  registered = true;
  registerFrontend('amphionlive-1', options => new FlexiSlmDuplexFrontend(options, 'delegation'));
  registerFrontend('amphionlive-1-qa', options => new FlexiSlmDuplexFrontend(options, 'qa'));
}

// Loading the module is asking for them, as it was while provider-realtime held them.
registerLabFrontends();

export {FlexiSlmDuplexFrontend} from './flexislm.js';
export type {
  FlexiSlmClientFrame,
  FlexiSlmMode,
  FlexiSlmServerFrame,
  FrameSocket,
  FrameSocketFactory,
} from './flexislm.js';
export {APPROVAL_PENDING_TEXT, FlexiSlmRuntime} from './flexislm-runtime.js';
export type {InputUnit} from './flexislm-runtime.js';
export * as FLEXISLM_CONTRACT from './flexislm-contract.js';
