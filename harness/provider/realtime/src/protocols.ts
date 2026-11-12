 * client. Full-duplex frontends such as FlexiSLM are registered by the lab and
 * speak their own protocol over the `duplex-websocket` transport.
export type RealtimeProtocol = 'openai-realtime' | 'azure-openai-realtime' | 'qwen-audio-realtime';
export const KEYLESS_FRONTENDS: readonly string[] = ['flexislm-duplex', 'flexislm-duplex-qa'];
/**
 * What status and logs call a local frontend that names no model: its server
 * owns the model, and the OpenAI default would name one it never runs.
 */
export const FRONTEND_MODEL_NAMES: Readonly<Record<string, string>> = {
  'flexislm-duplex': 'FlexiSLM',
  'flexislm-duplex-qa': 'FlexiSLM',
};

