// The codex provider prefixes every delegation context append with this.
const BACKEND_PREFIX = '[BACKEND] ';
// The realtime model delegates natively; fine-tuning formats express that as a tool call.
const DELEGATE_TOOL: FineTuneTool = {
  type: 'function',
  function: {
    name: 'delegate',
    description:
      'Hand a request to the background coding agent. Its progress and result come back as [BACKEND] messages.',
    parameters: {
      type: 'object',
      properties: {text: {type: 'string', description: "The request, in the user's words"}},
      required: ['text'],
    },
  },
};
/**
 * A notice the runtime gave the voice frontend, before any frontend worded it.
 * A recording made with one frontend can be rendered for another from these,
 * such as FlexiSLM's training format.
 */
export interface FrontendNoticeRecord {
  at: string;
  /** Seconds into the recording. */
  t?: number;
  notice: FrontendNotice;
}

  /** What the runtime told the voice frontend, as the recorder saw it. */
  notices?: FrontendNoticeRecord[];
  /** Present for `/live record` sessions: the notices behind the voice model's backend context. */
  frontend?: {notices: FrontendNoticeRecord[]};
/** A message in the OpenAI chat fine-tuning format. */
export type FineTuneMessage =
  | {role: 'system'; content: string}
  | {
      role: 'user';
      content:
        | string
        | Array<{type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string}}>;
    }
  | {
      role: 'assistant';
      content: string | null;
      /** The model's thinking, as open-weight chat templates name it. */
      reasoning_content?: string;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: {name: string; arguments: string};
      }>;
    }
  | {role: 'tool'; tool_call_id: string; content: string};

export interface FineTuneTool {
  type: 'function';
  function: {name: string; description: string; parameters: unknown};
}

/** One conversation, exactly as one model saw it: one line of a fine-tuning JSONL file. */
export interface FineTuneSample {
  messages: FineTuneMessage[];
  tools?: FineTuneTool[];
}

/** The fine-tuning samples of one session export, one list per model. */
export interface FineTuneExport {
  /** One sample per voice session in the log. */
  voice: FineTuneSample[];
  /** The coding agent's conversation on the exported branch. */
  agent: FineTuneSample[];
}

): FineTuneSample {
  const messages: FineTuneMessage[] = [{role: 'system', content: setup.instructions}];
  for (const item of setup.initialItems) {
    const text = item.content.map(part => part.text).join('');
    if (text) messages.push({role: 'system', content: text});
  }
  const memories = savedMemoriesBlock(setup.savedMemories ?? []);
  if (memories) messages.push({role: 'system', content: memories});
  let memoryCalls = 0;
  // The tool message answering the latest delegation, open until the next turn.
  let open: {id: string; message: Extract<FineTuneMessage, {role: 'tool'}>} | undefined;
  for (const item of items) {
    if (item.kind === 'speech') {
      open = undefined;
      messages.push({role: item.role, content: item.text});
    } else if (item.kind === 'delegation') {
        content: null,
        tool_calls: [
          {
            id: item.id,
            type: 'function',
            function: {
              name: DELEGATE_TOOL.function.name,
              arguments: JSON.stringify({text: item.text}),
            },
          },
        ],
      });
      open = {id: item.id, message: {role: 'tool', tool_call_id: item.id, content: ''}};
      messages.push(open.message);
    } else if (item.kind === 'memory') {
      // As trained: the call gets no tool message.
        content: null,
        tool_calls: [
          {
            id: `memory_${++memoryCalls}`,
              name: MEMORY_TOOL.name,
              arguments: JSON.stringify({op: item.op, text: item.text}),
            },
          },
        ],
      });
    } else if (item.kind === 'context') {
      const text = item.delegationId ? `${BACKEND_PREFIX}${item.text}` : item.text;
      if (open && item.delegationId === open.id) {
        open.message.content = open.message.content ? `${open.message.content}\n${text}` : text;
      } else {
        messages.push({role: 'system', content: text});
      }
    }
  }
  // A frontend with a memory tool always starts with a list of saved memories, maybe empty.
  const offersMemory = setup.savedMemories !== undefined || memoryCalls > 0;
  return {
    messages,
    tools: offersMemory
      ? [DELEGATE_TOOL, {type: 'function', function: MEMORY_TOOL}]
      : [DELEGATE_TOOL],
  };
