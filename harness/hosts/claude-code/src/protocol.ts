/**
 * The wire between the AmphionLive mod and its host lives in the mod's own folder,
 * `plugin/hooks/protocol.ts`, because a mod imports only files inside it. The
 * host compiles that one file and reads it from here.
 */
export * from '../plugin/hooks/protocol.js';
