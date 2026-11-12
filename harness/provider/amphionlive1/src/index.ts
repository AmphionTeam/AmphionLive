/**
 * The experimental full-duplex frontend: FlexiSLM, in delegation and Q&A mode. It becomes
 * selectable through `frontend.provider` once {@link registerLabFrontends} has run; the
 * controller runs it before it builds a frontend.
 */

let registered = false;

/** Makes the lab frontends selectable by name; later calls do nothing. */
export function registerLabFrontends(): void {
  if (registered) return;
  registered = true;
}

// Loading the module is asking for them, as it was while provider-realtime held them.
registerLabFrontends();

export {APPROVAL_PENDING_TEXT, FlexiSlmRuntime} from './flexislm-runtime.js';
export type {InputUnit} from './flexislm-runtime.js';
export * as FLEXISLM_CONTRACT from './flexislm-contract.js';
