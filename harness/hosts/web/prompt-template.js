/*
 * The system prompt and tools a call's model reads, assembled by the page before the call (the Configuration tab):
 * the steps of model_serving/amphionlive1/layout.py (session_context, MimoSessionLayout.system_text and tool_block,
 * session_tools), from the serving files GET /demo/prompt-template sends (serving-prompts.mjs). tests/fixtures/
 * web-prompt-cases.json pins both: model_serving/tests/test_web_prompt_template.py writes it from the Python code and
 * tests/web-prompt-template.test.mjs holds this copy to it. In a call the server's own copy (session.ready with
 * show_prompt) is the one shown. What the server adds on its side (an account's memories and guidelines, its own
 * --assistant-instructions) cannot be known here.
 */

/** layout.SERVING_IDENTITY: the opening sentence that replaces the bundled prompt's own. */
export const SERVING_IDENTITY = {
  en: 'You are AmphionLive, a full-duplex voice agent developed by Amphion Team.',
  zh: '你是 AmphionLive，一个由安菲翁科技开发的全双工语音智能体。',
};

/** Notes shared by plain Q&A and the call plans that use them. */
export const SERVING_NAME_RULE = {
  "en": "Whenever the caller asks your name or who you are, including after an interruption, introduce yourself with “My name is AmphionLive” in English or “我叫AmphionLive” in Chinese.",
  "zh": "对方问你叫什么名字或你是谁时，即使是中途打断，也用第一人称报出名字，中文回答“我叫AmphionLive”，英文回答“My name is AmphionLive”。"
};

export const SUBMITTED_TEXT_RULE = {
  "en": "Treat submitted text as a new user turn. Use the preceding request and give the full result. Translate, summarize or rewrite directly. Read app help only for a question about using this app. If the task is unclear, ask what to do with the text.",
  "zh": "用户发来的文字是新的对话输入。结合之前说好的任务，直接给出完整结果。翻译、总结和改写由你直接完成。只有用户询问本应用如何使用时才查帮助。如果任务不明确，简短询问要怎么处理。"
};

/** layout.WITHOUT_DELEGATE_DROPS: what a call with delegate left out of its tools drops from the V5.1 prompt. */
export const WITHOUT_DELEGATE_DROPS = {
  en: [' Use delegate for workspace tasks, and for looking things up (the web, live or recent information, specific '
    + 'facts, or anything the user asks to search), when the available frontend tools cannot fully handle them.',
  '\nWhen the user says they will send you something, reply briefly and wait for it; call delegate only after '
    + 'it has arrived, and write [paste #n] for typed or pasted text #n.'],
  zh: ['可用的前端工具无法完整处理的工作区任务，以及需要查找的信息（网上、实时或最新的信息、具体事实，或用户要求搜索的内容），使用 delegate。',
    '\n用户说要发给你东西时，简短回应并等待；东西到了再调用 delegate，用 [paste #n] 指代第 n 段输入或粘贴的文字。'],
};

let template; // what /demo/prompt-template sent, or null where the server has none

export async function loadPromptTemplate() {
  if (template !== undefined) return template;
  try {
    const response = await fetch('/demo/prompt-template', {cache: 'no-cache'});
    template = response.ok ? await response.json() : null;
  } catch {
    template = null;
  }
  return template;
}

export function promptTemplate() {
  return template ?? null;
}

/** layout._frontend_tools: the contract's tool schemas, with the delegate override in context. */
export function frontendTools(contract, forContext = true) {
  const override = forContext ? contract.delegate_tool_override : undefined;
  return contract.tool_schemas.map(schema => (override && schema.name === 'delegate'
    ? {...schema, description: override.description, parameters: {...schema.parameters, required: override.required}}
    : schema));
}

/** Python's ' '.join(text.split()). */
const squash = text => String(text).split(/\s+/).filter(Boolean).join(' ');

function savedMemoriesBlock(notes) {
  return `Saved memories:\n${notes.map(note => `- ${note}`).join('\n')}`;
}

/** layout.frontend_system_text: the contract's prompt, then the saved memories when there are any. */
function frontendSystemText(contract, memories) {
  const notes = memories.filter(note => String(note).trim()).map(squash);
  return contract.system_prompt + (notes.length ? `\n\n${savedMemoriesBlock(notes)}` : '');
}

/** layout.without_delegate_prompt: drop the backend delegation rules from the serving prompt. */
function withoutDelegatePrompt(prompt, language) {
  for (const text of WITHOUT_DELEGATE_DROPS[language]) {
    if (prompt.split(text).length !== 2) throw new Error(`serving delegation prompt (${language}) has changed`);
    prompt = prompt.replace(text, '');
  }
  return prompt;
}

/** layout.session_tools: a client's own tools as training renders them, the contract's text rewrites applied. */
function sessionTools(tools, contract) {
  if (!Array.isArray(tools) || tools.some(tool => typeof tool?.name !== 'string' || typeof tool.description !== 'string'
    || !tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters)))
    throw new Error('session_tools must be a list of {name, description, parameters}');
  const own = tools.map(({name, description, parameters}) => ({name, description, parameters}));
  const taken = new Set(contract.tool_schemas.map(schema => schema.name));
  const names = own.map(tool => tool.name);
  if (new Set(names).size !== names.length || names.some(name => taken.has(name)))
    throw new Error(`session_tools names must be unique and not ${[...taken].sort().join(', ')}`);
  if (!own.length || !contract.tool_text_rewrites) return own;
  let text = JSON.stringify(own);
  for (const [from, to] of contract.tool_text_rewrites) text = text.replaceAll(from, to);
  return JSON.parse(text);
}

/**
 * The session's system text and the tools in its tools block, as the server builds them for `plan`:
 *   {contract (a file name; the template's default), mode: 'qa' | 'delegation', language: 'en' | 'zh', memories,
 *    sessionTools, withoutTools, instructions, basePrompt, assistantInstructions, accountInstructions, memoryTool,
 *    qaAssistantPrompt}
 * Returns {systemPrompt, tools: [{name, description, parameters}], contract}.
 */
export function assemblePrompt(served, plan) {
  const file = plan.contract ?? served.default;
  const contract = served.contracts[file];
  if (!contract) throw new Error(`no contract ${file}`);
  const mode = plan.mode === 'delegation' ? 'delegation' : 'qa';
  const language = plan.language ?? 'en';
  if (!['en', 'zh'].includes(language)) throw new Error('prompt_language must be en or zh');
  const instructions = String(plan.instructions ?? '').trim();
  const basePrompt = plan.basePrompt ?? true;
  if (!basePrompt && !instructions) throw new Error('base_prompt false needs instructions');
  const memories = instructions ? [] : (plan.memories ?? []).map(String);
  const own = sessionTools(plan.sessionTools ?? [], contract);
  const without = plan.withoutTools ?? [];
  const contractNames = new Set(contract.tool_schemas.map(schema => schema.name));
  if (without.some(name => !contractNames.has(name)) || (without.length && !own.length))
    throw new Error('without_tools must name contract tools and accompany session_tools');
  const qaPrompt = mode === 'qa' && !plan.qaAssistantPrompt;

  let systemPrompt;
  if (instructions) {
    systemPrompt = basePrompt ? `${frontendSystemText(contract, memories)}\n\n${instructions}` : instructions;
  } else {
    let base;
    if (qaPrompt) {
      const notes = [SERVING_NAME_RULE[language], SUBMITTED_TEXT_RULE[language]];
      base = withoutDelegatePrompt(served.v5_1[language], language) + `\n\n${savedMemoriesBlock(notes)}`;
    } else {
      base = frontendSystemText(contract, memories);
      if (mode === 'delegation' && contract.protocol === 'duplex_v5_1') {
        const prompt = served.v5_1[language];
        const servingPrompt = without.includes('delegate') ? withoutDelegatePrompt(prompt, language) : prompt;
        base = servingPrompt + base.slice(contract.system_prompt.length);
      } else if (language === 'zh') {
        const original = contract.system_prompt;
        if (!(original in served.zh)) throw new Error('no Chinese translation for this checkpoint system prompt');
        base = served.zh[original] + base.slice(original.length);
      }
    }
    // The bundled prompt's opening role sentence gives way to the serving identity.
    const stop = base.indexOf(language === 'zh' ? '。' : '.');
    base = SERVING_IDENTITY[language] + (stop < 0 ? '' : base.slice(stop + 1));
    const guidelines = [plan.assistantInstructions, plan.accountInstructions].filter(Boolean).join('\n\n');
    systemPrompt = base + (guidelines ? `\n\nConversation guidelines:\n${guidelines}` : '');
  }

  const contractTools = frontendTools(contract).filter(tool => plan.memoryTool || tool.name !== 'memory');
  let tools = [];
  if (mode === 'delegation') tools = own.length ? [...contractTools.filter(tool => !without.includes(tool.name)), ...own] : contractTools;
  else if (plan.qaAssistantPrompt) tools = contractTools.filter(tool => tool.name === 'memory');
  return {systemPrompt, tools, contract: file};
}
