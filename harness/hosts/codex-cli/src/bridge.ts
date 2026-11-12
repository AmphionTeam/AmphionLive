/** Validation at the official MCP and hook boundaries. */
export const MAX_RPC_BYTES = 32 * 1024 * 1024;
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected an object');
  return value as Record<string, unknown>;
}
export function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a string');
  return value;
}
export function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new Error('Expected an integer');
  return value;
}
export function sessionId(value: unknown): string {
  const id = string(value);
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw new Error('Invalid Codex session id');
  return id;
}
