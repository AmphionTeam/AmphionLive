// The model server's prompt files (model_serving/config), served as GET /demo/prompt-template so the page can show
// a workspace's system prompt before a call (prompt-template.js assembles it the way layout.py does).
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const CONFIG = fileURLToPath(new URL('../../../model_serving/config/', import.meta.url));
const CONTRACTS = ['frontend_contract.json', 'frontend_contract_v3.json', 'frontend_contract_v5.json', 'frontend_contract_v5_1.json'];
const PREVIEWS = ['1.1-0.6b', '1.1-1.7b', '1.1-4b', '1.1-9b'];
export const PROMPT_PROFILES = ['auto', 'training', 'reproduction', '9b_reproduction', '9b_deployment', '9b_override', ...PREVIEWS];

/** The checkpoint contract and prompt profile to preview, or undefined in a standalone copy of the web client. */
export async function servingPrompts(contract = 'frontend_contract_v5_1.json', profile = 'auto') {
  const read = async name => JSON.parse(await readFile(join(CONFIG, name), 'utf8'));
  try {
    const contracts = Object.fromEntries(await Promise.all(CONTRACTS.map(async name => [name, await read(name)])));
    if (!Object.hasOwn(contracts, contract) || !PROMPT_PROFILES.includes(profile)) return undefined;
    let preview;
    const size = PREVIEWS.includes(profile) ? profile.slice(4) : undefined;
    if (size) {
      if (contract !== 'frontend_contract_v5_1.json') return undefined;
      const variants = await read('prompts/1.1.json');
      preview = variants.profiles[variants.sizes[size]];
      if (!preview) return undefined;
    }
    const [reproduction, nineBReproduction, nineBOverride, legacyAssistant, trainingZh] = await Promise.all([
      read('prompts/reproduction.json'), read('prompts/9b_reproduction.json'),
      read('prompts/9b_deployment.json'), read('prompts/legacy_assistant.json'),
      profile === 'training' || (size && size !== '9b') ? read('prompts/mlx/system_prompts_zh.json') : undefined,
    ]);
    const selected = profile === '9b_override' ? '9b_deployment' : profile;
    return {default: contract, profile: selected, contracts, reproduction, nineBReproduction, nineBOverride,
      legacyAssistant, trainingZh, ...(preview ? {preview} : {})};
  } catch {
    return undefined;
  }
}
