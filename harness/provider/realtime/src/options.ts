import type {fetch as undiciFetch} from 'undici';
import type {RealtimeProtocol} from './protocols.js';

/** Everything a frontend needs to reach its endpoint. */
export interface RealtimeApiOptions {
  /** Frontend name, as `frontend.provider`; an override wins over the file (`/live qa`). */
  provider?: string;
  apiKey: string;
  baseUrl?: string;
  transport?: 'webrtc' | 'websocket';
  websocketUrl?: string;
  promptLanguage?: 'en' | 'zh';
  /** The vendor wire protocol. Azure GA uses model= on /openai/v1/realtime. */
  protocol?: RealtimeProtocol;
  /** Optional Azure deployment name; otherwise model is used as the route value. */
  deployment?: string;
  /** Klink normally uses bearer; direct Azure API-key auth uses api-key. */
  authHeader?: 'bearer' | 'api-key';
  model?: string;
  voice?: string;
  /**
   * Playout rate of the frontend's audio, in Hz. Omitted, the engine plays
   * 24 kHz, which is what every OpenAI-compatible realtime API returns.
   */
  outputSampleRate?: number;
  transcriptionModel?: string;
  safetyIdentifier?: string;
  fetch?: typeof undiciFetch;
}
