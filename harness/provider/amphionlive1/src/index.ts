/**
 * The AmphionLive-1.0 frontend supports delegation and Q&A. It becomes
 * selectable through `frontend.provider` once {@link registerLabFrontends} has run; the
 * controller runs it before it builds a frontend.
 */
import {registerFrontend} from '@amphionlive/provider-realtime';
import {AmphionLiveDuplexFrontend} from './frontend.js';

let registered = false;

/** Makes the lab frontends selectable by name; later calls do nothing. */
export function registerLabFrontends(): void {
  if (registered) return;
  registered = true;
  registerFrontend(
    'amphionlive-1',
    options => new AmphionLiveDuplexFrontend(options, 'delegation')
  );
  registerFrontend('amphionlive-1-qa', options => new AmphionLiveDuplexFrontend(options, 'qa'));
}

// Loading the module is asking for them, as it was while provider-realtime held them.
registerLabFrontends();

export {AmphionLiveDuplexFrontend} from './frontend.js';
export type {
  AmphionLiveClientFrame,
  AmphionLiveMode,
  AmphionLiveServerFrame,
  FrameSocket,
  FrameSocketFactory,
} from './frontend.js';
export {APPROVAL_PENDING_TEXT, AmphionLiveRuntime} from './runtime.js';
export type {InputUnit} from './runtime.js';
export * as AMPHIONLIVE_CONTRACT from './contract.js';

// Preserve imports from the original workspace package. New code uses the names above.
export {AmphionLiveDuplexFrontend as FlexiSlmDuplexFrontend} from './frontend.js';
export type {
  AmphionLiveClientFrame as FlexiSlmClientFrame,
  AmphionLiveMode as FlexiSlmMode,
  AmphionLiveServerFrame as FlexiSlmServerFrame,
} from './frontend.js';
export {AmphionLiveRuntime as FlexiSlmRuntime} from './runtime.js';
export * as FLEXISLM_CONTRACT from './contract.js';
