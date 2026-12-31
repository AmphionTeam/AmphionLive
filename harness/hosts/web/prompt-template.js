/*
 * The system prompt and tools a call's model reads, assembled by the page before the call (the Configuration tab):
 * the steps of model_serving/amphionlive1/layout.py (session_context, MimoSessionLayout.system_text and tool_block,
 * session_tools), from the serving files GET /demo/prompt-template sends (serving-prompts.mjs). tests/fixtures/
 * web-prompt-cases.json pins both: model_serving/tests/test_web_prompt_template.py writes it from the Python code and
 * tests/web-prompt-template.test.mjs holds this copy to it. In a call the server's own copy (session.ready with
 * show_prompt) is the one shown. What the server adds on its side (an account's memories and guidelines, its own
 * --assistant-instructions) cannot be known here.
 */

/** Notes for the browser's delegated call plans. */
export const SERVING_NAME_RULE = {
  "en": "Whenever the caller asks your name or who you are, including after an interruption, introduce yourself with “My name is AmphionLive” in English or “我叫AmphionLive” in Chinese.",
  "zh": "对方问你叫什么名字或你是谁时，即使是中途打断，也用第一人称报出名字，中文回答“我叫AmphionLive”，英文回答“My name is AmphionLive”。"
};

export const SUBMITTED_TEXT_RULE = {
  "en": "Treat submitted text as a new user turn. Use the preceding request and give the full result. Translate, summarize or rewrite directly. Read app help only for a question about using this app. If the task is unclear, ask what to do with the text.",
  "zh": "用户发来的文字是新的对话输入。结合之前说好的任务，直接给出完整结果。翻译、总结和改写由你直接完成。只有用户询问本应用如何使用时才查帮助。如果任务不明确，简短询问要怎么处理。"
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

export function usesTrainedSchema(profile) {
  return ['training', '9b_reproduction', '9b_deployment', '9b_override'].includes(profile)
    || /^1\.1-(0\.6|1\.7|4|9)b$/.test(profile);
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

function withMemories(prompt, memories) {
  const notes = memories.filter(note => String(note).trim()).map(squash);
  return prompt + (notes.length ? `\n\nSaved memories:\n${notes.map(note => `- ${note}`).join('\n')}` : '');
}

function assistantSystemText(contract, language, memories, legacy) {
  const original = contract.system_prompt;
  if (Object.hasOwn(legacy.prompts, original)) return withMemories(legacy.prompts[original][language], memories);
  if (language === 'zh') throw new Error('no Chinese translation for this checkpoint system prompt');
  const text = withMemories(original, memories);
  const stop = text.indexOf('.');
  return legacy.english_identity + (stop < 0 ? '' : text.slice(stop + 1));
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
 *    qaAssistantPrompt, sceneInstructions}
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
  const training = served.profile === 'training';
  // These profiles show the trained definitions. Only an explicit opt-in enables saved notes.
  const trainedSchema = usesTrainedSchema(served.profile);
  const ignoreMemories = trainedSchema && plan.memoryTool !== true;
  const memories = instructions || ignoreMemories ? [] : (plan.memories ?? []).map(String);
  const own = sessionTools(plan.sessionTools ?? [], contract);
  const without = plan.withoutTools ?? [];
  const contractNames = new Set(contract.tool_schemas.map(schema => schema.name));
  if (without.some(name => !contractNames.has(name)) || (without.length && !own.length))
    throw new Error('without_tools must name contract tools and accompany session_tools');
  const plainQA = mode === 'qa' && !plan.qaAssistantPrompt;

  const toolMode = without.includes('delegate') ? 'tool_call' : 'delegation';
  const promptCase = plainQA ? 'qa' : toolMode;
  let systemPrompt;
  if (served.preview && (instructions || mode === 'delegation' || plainQA)) {
    const canonical = contract[served.reproduction[promptCase]];
    const base = served.preview[promptCase]?.[language]
      ?? (language === 'zh' ? served.trainingZh?.[canonical] : undefined) ?? canonical;
    if (instructions) {
      systemPrompt = basePrompt ? `${base}\n\n${instructions}` : instructions;
    } else {
      systemPrompt = plainQA ? base : withMemories(base, memories);
    }
  } else if (instructions) {
    systemPrompt = basePrompt ? `${withMemories(contract.system_prompt, memories)}\n\n${instructions}` : instructions;
  } else {
    const v51 = contract.protocol === 'duplex_v5_1';
    const reproduce = served.profile === 'auto' ? v51
      : training || ['reproduction', '9b_reproduction'].includes(served.profile);
    let base;
    if (reproduce && (mode === 'delegation' || plainQA)) {
      const field = served.reproduction[promptCase];
      const localized = served.profile === '9b_reproduction' ? served.nineBReproduction[promptCase] : undefined;
      const canonical = contract[field] ?? contract[served.reproduction.qa];
      const prompt = training && language === 'zh' ? served.trainingZh[canonical] ?? canonical
        : localized?.[language] ?? canonical;
      base = plainQA ? prompt : withMemories(prompt, memories);
    } else if (plainQA) {
      base = served.nineBOverride.qa[language];
    } else if (mode === 'delegation' && v51) {
      base = withMemories(served.nineBOverride[toolMode][language], memories);
    } else {
      base = assistantSystemText(contract, language, memories, served.legacyAssistant);
    }
    systemPrompt = base;
  }
  if (!instructions) {
    const scene = ignoreMemories && mode === 'delegation' && plan.sceneInstructions !== undefined ? plan.sceneInstructions : '';
    if (typeof scene !== 'string' || [...scene].length > 12000)
      throw new Error('scene_instructions must be text of at most 12000 characters');
    const guidelines = [plan.assistantInstructions, plan.accountInstructions, scene].filter(Boolean).join('\n\n');
    systemPrompt += (guidelines ? `\n\nConversation guidelines:\n${guidelines}` : '');
  }

  const showMemory = plan.memoryTool ?? (trainedSchema && mode === 'delegation' && !instructions);
  const contractTools = frontendTools(contract, !trainedSchema).filter(tool => showMemory || tool.name !== 'memory');
  let tools = [];
  if (mode === 'delegation') tools = own.length ? [...contractTools.filter(tool => !without.includes(tool.name)), ...own] : contractTools;
  else if (plan.qaAssistantPrompt) tools = contractTools.filter(tool => tool.name === 'memory');
  return {systemPrompt, tools, contract: file};
}
