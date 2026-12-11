import {registerFrontend} from './registry.js';
import {OpenAIRealtimeProvider} from './provider.js';

// The lab's full-duplex frontends register themselves from @amphionlive/provider-amphionlive1.
registerFrontend('openai-realtime', options => new OpenAIRealtimeProvider(options));

export {OpenAIRealtimeProvider} from './provider.js';
export type {RealtimeApiOptions} from './options.js';
export {createFrontend, listFrontends, registerFrontend} from './registry.js';
export type {
  FrontendFactory,
  FrontendMetadata,
  FrontendSetup,
  RealtimeFrontend,
} from './registry.js';
export {BUILTIN_FRONTENDS, DEFAULT_FRONTEND, PROTOCOLS} from './protocols.js';
export type {AudioTransportMode, RealtimeProtocol} from './protocols.js';
export {
  amphionLiveConfigPath,
  loadAmphionLiveConfig,
  isProjectConfigPath,
  projectConfigTrusted,
  projectEndpointFields,
  recommendedConfigPath,
  resolveFrontendConfig,
  saveAmphionLiveConfig,
  setEnvVariable,
  userConfigPath,
  validateAmphionLiveConfig,
  withEnvFile,
} from './config.js';
export type {
  AmphionLiveConfig,
  AmphionLiveDraftConfig,
  AmphionLiveFrontendConfig,
  AmphionLiveSwitches,
} from './config.js';
export {
  frontendConfigured,
  frontendEnvironment,
  resolveRealtimeOptions,
  selectFrontend,
} from './select.js';
export type {ResolvedFrontendOptions, SelectFrontendOptions} from './select.js';
