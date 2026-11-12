// What a streaming Pi message is busy with, for voice progress while nothing else is said.
import {targetOf} from '@amphionlive/core/task-reporter';

/** What a streaming assistant message is producing right now. */
export function describeStreaming(message: unknown): string {
  const content = (message as {content?: unknown} | undefined)?.content;
  const last = Array.isArray(content)
    ? (content.at(-1) as Record<string, unknown> | undefined)
    : undefined;
  switch (last?.type) {
    case 'toolCall': {
      const name = typeof last.name === 'string' ? last.name : 'tool';
      const args = last.arguments;
      const target = targetOf(args);
      const lines = lineCount(args);
      return `Writing a ${name} call${target ? ` for ${target}` : ''}${lines > 1 ? `, about ${lines} lines so far` : ''}`;
    }
    case 'text': {
      const lines = lineCount(last.text);
      return `Writing its reply${lines > 1 ? `, about ${lines} lines so far` : ''}`;
    }
    case 'thinking':
      return 'Thinking';
    default:
      return 'Waiting for the model';
  }
}

/** Lines in the longest text inside a value, such as the content being written. */
function lineCount(value: unknown): number {
  if (typeof value === 'string') return value ? value.split('\n').length : 0;
  if (value && typeof value === 'object') {
    return Math.max(0, ...Object.values(value).map(lineCount));
  }
  return 0;
}
