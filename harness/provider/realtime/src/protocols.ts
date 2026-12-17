/**
 * Wire protocols this package can speak.
 *
 * `openai-realtime` and its Azure and Qwen variants are half duplex: the server
 * segments turns with VAD and the voice model delegates work back to the
 * client. Full-duplex frontends such as AmphionLive-1.0 are registered by the lab and
 * speak their own protocol over the `duplex-websocket` transport.
 */
export type RealtimeProtocol = 'openai-realtime' | 'azure-openai-realtime' | 'qwen-audio-realtime';

/** Media transport a frontend needs from the audio engine. */
export type AudioTransportMode = 'webrtc' | 'websocket' | 'qwen-websocket' | 'duplex-websocket';

/** Frontend names the configuration validator accepts as built-ins. */
export const BUILTIN_FRONTENDS = ['openai-realtime', 'amphionlive-1', 'amphionlive-1-qa'] as const;

/** Frontends served from a local deployment, which usually takes no key. */
export const KEYLESS_FRONTENDS: readonly string[] = ['amphionlive-1', 'amphionlive-1-qa'];

export const DEFAULT_FRONTEND = 'openai-realtime';

/**
 * What status and logs call a local frontend that names no model: its server
 * owns the model, and the OpenAI default would name one it never runs.
 */
export const FRONTEND_MODEL_NAMES: Readonly<Record<string, string>> = {
  'amphionlive-1': 'AmphionLive-1.0',
  'amphionlive-1-qa': 'AmphionLive-1.0',
};

/**
 * The voice a frontend gets when none is set. AmphionLive-1.0 servers take `default` as their
 * own reference voice (`--voice-ref`); OpenAI's default (`marin`) is not one of its voices.
 */
export const FRONTEND_DEFAULT_VOICES: Readonly<Record<string, string>> = {
  'amphionlive-1': 'default',
  'amphionlive-1-qa': 'default',
};

export const PROTOCOLS: readonly RealtimeProtocol[] = [
  'openai-realtime',
  'azure-openai-realtime',
  'qwen-audio-realtime',
];
