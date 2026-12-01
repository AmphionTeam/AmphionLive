// The model server's prompt files (model_serving/config), served as GET /demo/prompt-template so the page can show
// a workspace's system prompt before a call (prompt-template.js assembles it the way layout.py does).
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const CONFIG = fileURLToPath(new URL('../../../model_serving/config/', import.meta.url));
const CONTRACTS = ['frontend_contract.json', 'frontend_contract_v3.json', 'frontend_contract_v5.json', 'frontend_contract_v5_1.json'];

/**
 * {default, contracts: {file: contract}, zh, v5_1}, or undefined when this directory was copied without the repo.
 * `contract`: the file the served checkpoint names (the V5.1 contract the current models are trained on, unless told).
 */
export async function servingPrompts(contract = 'frontend_contract_v5_1.json') {
  const read = async name => JSON.parse(await readFile(join(CONFIG, name), 'utf8'));
  try {
    const contracts = Object.fromEntries(await Promise.all(CONTRACTS.map(async name => [name, await read(name)])));
    if (!contracts[contract]) return undefined;
    return {default: contract, contracts, zh: await read('system_prompts_zh.json'),
      v5_1: await read('serving_delegation_prompts_v5_1.json')};
  } catch {
    return undefined;
  }
}
