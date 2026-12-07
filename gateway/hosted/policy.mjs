// The hosted DSH agent's system prompt, LiveCode's part:
//   - agent-policy.json: the deployment persona (prefix and suffix around DSH's built-in sections), read by worker.mjs
//     and shown in 设置 → 通话提示词 as the default (the gateway reads the same file, DUPLEX_HOSTED_POLICY_FILE);
//   - the account's own 「服务端 Agent 提示词」: per call, from the gateway's session.attach (agent_prompt). It replaces
//     the whole deployment persona for that account: its text takes the prefix's place and the suffix is dropped.
//     DSH's built-in sections (harness identity, tools, workspace, permissions) stay as they are, and tool, approval
//     and credential policy are enforced in code, not by the prompt.

export const AGENT_PROMPT_MAX = 16000;              // auth_store.AGENT_PROMPT_MAX_CHARS
export const PREFIX_SECTION = 'deployment:persona-prefix';
export const SUFFIX_SECTION = 'deployment:persona-suffix';

/** "2026-11-20 09:30:00" in Asia/Shanghai, the text {current_time} becomes. */
export function shanghaiTime(now) {
  return now.toLocaleString('sv-SE', {timeZone: 'Asia/Shanghai'});
}

/** The DSH system-prompt plugin config: the policy file with the start time filled in. */
export function personaConfig(policy, now) {
  const time = shanghaiTime(now);
  if (typeof policy?.persona_prefix !== 'string' || typeof policy?.persona_suffix !== 'string')
    throw new Error('agent-policy.json needs persona_prefix and persona_suffix');
  return {personaPrefix: policy.persona_prefix.split('{current_time}').join(time), personaSuffix: policy.persona_suffix};
}

/** The account's prompt as the agent reads it, or undefined for none / not a usable string. */
export function agentPromptText(value, now = new Date()) {
  if (typeof value !== 'string') return undefined;
  const text = [...value.replace(/\0/g, '').trim()].slice(0, AGENT_PROMPT_MAX).join('');
  if (!text) return undefined;
  return text.split('{current_time}').join(shanghaiTime(now));
}

/** An assembly with the deployment persona replaced by ``text``: the prefix section carries it, the suffix goes. */
export function replacePersona(assembly, text) {
  const own = {name: PREFIX_SECTION, order: 0, text, interpolate: false};   // a user's {{...}} is literal
  let placed = false;
  const sections = [];
  for (const section of assembly.sections ?? []) {
    if (section.name === SUFFIX_SECTION) continue;
    if (section.name === PREFIX_SECTION) {
      sections.push({...section, text, interpolate: false});
      placed = true;
    } else sections.push(section);
  }
  if (!placed) {
    const at = sections.findIndex(section => section.order > 0);
    sections.splice(at < 0 ? sections.length : at, 0, own);
  }
  return {...assembly, sections};
}

/**
 * The account's prompt for the agent, from session.attach. A new attach sets it (or clears it when the call carries
 * none); a resume of the same call keeps it unless it carries its own. It stays after session.detach so a background
 * job the call started finishes under the same prompt; the next call's attach decides again.
 */
export class AgentPrompt {
  constructor(log = () => {}, clock = () => new Date()) {
    this.log = log;
    this.clock = clock;
    this.text = undefined;
    this.session = undefined;
  }

  get active() {
    return this.text !== undefined;
  }

  clear() {
    this.text = undefined;
  }

  incoming(frame) {
    if (!frame || typeof frame !== 'object' || frame.type !== 'session.attach') return;
    if (frame.resume && frame.session_id === this.session && !('agent_prompt' in frame)) return;
    this.session = frame.session_id;
    this.text = agentPromptText(frame.agent_prompt, this.clock());
    this.log({event: 'hosted_agent_prompt', custom: this.active, chars: this.active ? [...this.text].length : 0});
  }

  /** The system-prompt/assemble waterfall step: the assembly as DSH built it, with the account's prompt applied. */
  transform(assembly) {
    return this.text === undefined || !assembly ? assembly : replacePersona(assembly, this.text);
  }
}
