import {appSessionTools, helpIndex} from './app-tools.js';
import {VOICES} from './client.js';
import {SERVING_QA_PROMPT} from './prompt-template.js';
import {SERVICE_WITHOUT_TOOLS} from './service-calls.js';
import {demoHasPageTools, demoIsGame, demoReadOnly, demoSessionTools, demoVoiceInstructions,
  demoWorkspaces, localWorkspaces, workspaceRunsTools} from './workspace-preview.js';

/**
 * What a call to `target` sends and runs, the one place the call itself and the Configuration tab both read:
 *   callMode / sessionMode   the mode chosen, and the one session.start carries (tools need the delegation contract)
 *   agent / computer         the workspace the preview shows ({workspace}), and the computer attached, if any
 *   pageToolsOnly            no computer: tools answered by this page or the workspace's own page
 *   tools, memories          session_tools; the voice lines sent as memories
 *   instructions, basePrompt, withoutTools, greeting   a store's call, as its training wrote it
 */
export function planCall(target, {promptLanguage, appToolsOn, appToolChoices, mode, methods, selectedAgent, demoDelegating, sessionHooks = []}) {
  if (target.kind === 'service') {
    const store = target.store;
    // The store's tools as in training, and change_setting, so the caller can move the call on to another scene.
    const own = appToolsOn ? appSessionTools(appToolChoices()).filter(tool => tool.name === 'change_setting') : [];
    return {target, callMode: 'delegation', sessionMode: 'delegation', service: store, agent: undefined, computer: undefined,
      pageToolsOnly: false, appTools: own.length > 0, tools: [...(store?.tools ?? []), ...own], memories: [],
      instructions: store?.instructions ?? '', basePrompt: false, withoutTools: SERVICE_WITHOUT_TOOLS, promptLanguage: undefined,
      greeting: false};
  }
  // A plain call delegates when the switch in Chat says so; one from the orb on another page (voiceOnly) never does.
  const callMode = target.kind === 'plain' ? target.voiceOnly ? 'qa' : mode
    : target.kind === 'demo' && demoReadOnly() ? mode : 'delegation';
  let agent;
  let computer;
  let pageToolsOnly = false;
  let own = [];
  if (target.kind === 'plain') {
    computer = callMode === 'delegation' ? selectedAgent() : undefined;
    agent = computer;
  } else if (target.kind === 'local') {
    // A folder on this computer: its page answers its tools, and with delegation on, the agent here works in it
    // (local-agents.mjs). Without one, Launch starts Pi in it instead, talking from a terminal while this page previews.
    const here = methods.local && mode === 'delegation' && selectedAgent()?.kind === 'local' ? selectedAgent() : undefined;
    computer = here && {...here, workspace: target.workspace.name};
    agent = computer ?? {workspace: target.workspace.name};
    pageToolsOnly = !computer;
    own = target.workspace.tools;
  } else {
    // A site demo either delegates to its computer (no page tools) or runs on the page tools alone, with no computer
    // attached, so nothing can be handed off; other workspaces delegate as always. The computer is the workspace's
    // own in a demo deployment. A starter picked on its own has none, unless it is a working copy (live): the account's
    // own beside the gateway, where the server agent works with delegation on, or on this computer (serve.mjs, the blank
    // project in ~/AmphionLive) the agent here. A starter as it ships has none.
    agent = target.agent;
    // On the starters (demoReadOnly) the Delegation switch decides; picking a scene only recommends a value. On, the
    // backend takes hand-offs in the scene's working copy where there is one (live), else in its own temporary folder
    // as on a plain call, while the page keeps its tools. A demo deployment keeps its own site switch.
    const chosen = demoReadOnly() && mode === 'delegation' ? selectedAgent() : undefined;
    const server = ['server', 'local'].includes(chosen?.kind) && chosen.online && !chosen.busy ? chosen : undefined;
    const delegateTo = demoReadOnly() ? server : agent?.agent_id ? agent : undefined;
    const handOff = demoReadOnly() ? Boolean(server) : !demoIsGame(agent) && demoDelegating();
    // A page built here with its own tools.json plays on its tools alone when no computer is attached.
    pageToolsOnly = (demoHasPageTools(agent) && (!handOff || !delegateTo)) || (workspaceRunsTools(agent) && !delegateTo);
    computer = pageToolsOnly ? undefined : delegateTo;
    if (pageToolsOnly) own = demoSessionTools(agent);
    else if (server && target.workspace.live) agent = computer = {...server, workspace: target.workspace.name};
    else if (server) {
      computer = {...server};
      if (demoHasPageTools(agent)) own = demoSessionTools(agent);
    }
    // A page built here with its own tools.json (a game made on an earlier call): played by voice while the computer
    // can still change it.
    if (!pageToolsOnly && workspaceRunsTools(agent)) own = demoSessionTools(agent);
  }
  // The voice model's tools for this page go with every call. A game keeps to its own rules, with change_setting alone
  // of them, so the call can still move on to another scene by voice (as from a store's, above).
  const game = target.kind === 'demo' && demoIsGame(agent);
  const pageTools = appToolsOn ? appSessionTools({...appToolChoices(), help: Boolean(target.help)})
    .filter(tool => !game || tool.name === 'change_setting') : [];
  const appTools = pageTools.length > 0;
  const tools = [...own, ...pageTools];
  // A plain call with no backend takes the Q&A prompt (identity first), not the delegation contract's. Those tools
  // still need the contract, so the prompt goes as the call's whole instructions, and delegate stays out. So does a
  // site or a game run on its own tools with no computer (fourhz.ai, Robot Yard): delegation is off there, and the
  // scene's own lines follow the Q&A prompt. A store's call leaves delegate out too (SERVICE_WITHOUT_TOOLS).
  const ownToolsOnly = target.kind === 'demo' && !computer
    && (demoIsGame(agent) || demoHasPageTools(agent) || (demoReadOnly() && mode !== 'delegation'));
  const qa = (target.kind === 'plain' || ownToolsOnly) && !computer && tools.length > 0;
  const sceneLines = target.kind === 'plain' ? [] : demoVoiceInstructions(agent, Boolean(computer));
  const attachmentPrompt = promptLanguage === 'zh'
    ? '用户发来的文字是新的对话输入。结合之前说好的任务，直接给出完整结果。翻译、总结和改写由你直接完成。只有用户询问本应用如何使用时才查帮助。如果任务不明确，简短询问要怎么处理。'
    : 'Treat submitted text as a new user turn. Use the preceding request and give the full result. Translate, summarize or rewrite directly. Read app help only for a question about using this app. If the task is unclear, ask what to do with the text.';
  const plan = {target, callMode, sessionMode: callMode === 'delegation' || tools.length ? 'delegation' : 'qa', service: undefined,
    agent, computer, pageToolsOnly, appTools, tools, memories: qa ? [] : sceneLines,
    instructions: qa ? [qaInstructions(promptLanguage), ...sceneLines, ...(target.help ? [helpContext(promptLanguage)] : [])]
      .join('\n') : '', basePrompt: !qa,
    withoutTools: qa ? ['delegate'] : [], promptLanguage, greeting: true};
  if (plan.sessionMode === 'delegation') {
    if (qa) plan.instructions += '\n' + attachmentPrompt;
    else plan.memories = [...plan.memories, attachmentPrompt];
  }
  plan.memories = [...plan.memories, ...sessionHooks.flatMap(hook => hook(plan)?.memories ?? [])];
  return plan;
}

/**
 * The Q&A system prompt as the server builds it, and a line on using the tools it carries: this page's, in a call with
 * no backend.
 */
function qaInstructions(language) {
  if (language === 'zh') {
    return `${SERVING_QA_PROMPT.zh}\n当某个可用的工具能直接、完整地满足用户的请求时，使用该工具。按照每个工具的描述和输入 schema 调用。`;
  }
  return `${SERVING_QA_PROMPT.en}\nUse an available tool when it directly and fully satisfies the user's request. Follow each tool's description and input schema.`;
}

/**
 * For a call started from the Help page: Help's topics, and every answer about the app given through read_help, which
 * opens that topic on the page as it is spoken (as a site is answered by opening its pages).
 */
function helpContext(language) {
  return language === 'zh'
    ? `用户正在看 AmphionLive 的帮助页面，问的是这个应用。帮助的主题：\n${helpIndex('zh')}\n每个关于本应用的问题，都先用 read_help 打开最相关的主题：它会在页面上打开这个主题，让用户边听边看，并返回要说的内容。然后根据返回的 say 用自己的话简短回答。没有合适的主题时，直接简短回答。`
    : `The user is on the Help page of AmphionLive and asks about the app. Help's topics:\n${helpIndex('en')}\n`
      + 'For every question about the app, first call read_help with the topic that fits: it opens that topic on the page, '
      + 'so the user sees it as you talk, and returns what to say. Then answer briefly, in your own words, from its say. '
      + 'If no topic fits, answer briefly yourself.';
}

export function spokenTitle(workspace) {
  return workspace.name === 'fourhz' ? 'Four Hertz, fourhz.ai' : workspace.title;
}

export function sceneToolChoices({local, storesAvailable, tr}) {
  // Each scene with its title where that differs, and what kind it is, so "the company website" finds the site.
  const named = (name, title, kind) => {
    const words = [title && title.toLowerCase() !== name.toLowerCase() ? title : '', kind].filter(Boolean);
    return words.length ? `${name} (${words.join(', ')})` : name;
  };
  const kinds = {site: 'website', game: 'game', build: 'new project', local: 'folder'};
  const holdsCall = w => !local || w.live || demoHasPageTools({workspace: w.name});
  const scenes = [named('plain', tr('demo.plainCall')),
    ...(demoReadOnly() ? demoWorkspaces().filter(holdsCall).map(w => named(w.name, spokenTitle(w), kinds[w.kind])) : []),
    ...localWorkspaces().map(w => named(w.name, w.title, kinds.local)),
    ...(storesAvailable
      ? [named('service_call', tr('ws.serviceTitle'), 'phone call to a store')] : [])];
  // The talker's own voice is default to the model; clone always (audio pasted on the call makes one).
  return {voices: ['default', ...VOICES.slice(1).map(v => v.id), 'clone'], scenes};
}
