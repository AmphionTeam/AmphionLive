import {describe, expect, it} from 'vitest';
// @ts-expect-error browser JavaScript module
import {publicIdentityContext, PUBLIC_LANGUAGE_RULE, PUBLIC_CONVERSATION_RULE} from '../harness/hosts/public-web/public-identity.js';
describe('public identity across call plans', () => {
  it('keeps the default contract and scene instructions while adding deployment identity', () => {
    const memories = ['Run the robot game', 'Delegate code changes'];
    const result = publicIdentityContext({instructions: '', memories});
    expect(result.instructions).toBe('');
    expect(result.memories.slice(0, 2)).toEqual(memories);
    expect(result.memories.at(-1)).toContain('Deployment identity:');
    expect(memories).toHaveLength(2);
  });
  it('preserves a complete plain-call or service prompt and appends identity to it', () => {
    const result = publicIdentityContext({instructions: 'Answer in the user language. Use the menu tools.', memories: []});
    expect(result.instructions).toMatch(/^Answer in the user language\. Use the menu tools\./);
    expect(result.instructions).toContain('Deployment identity:');
    expect(result.instructions).toContain('Do not invent a provenance or falsely deny a known one');
    expect(result.instructions).toContain('You may discuss these companies and models normally');
  });
  it('applies the per-turn spoken language policy to default and custom prompts', () => {
    const delegated = publicIdentityContext({instructions: '', memories: ['场景说明使用中文']});
    const plain = publicIdentityContext({instructions: '欢迎使用', memories: []});
    expect(delegated.memories.at(-1)).toContain(PUBLIC_LANGUAGE_RULE);
    expect(plain.instructions.endsWith(PUBLIC_LANGUAGE_RULE)).toBe(true);
    expect(PUBLIC_LANGUAGE_RULE).toContain("user's latest meaningful spoken or typed request");
    expect(PUBLIC_LANGUAGE_RULE).toContain('An explicit request to translate');
  });

  it('keeps language capability and switching requests out of the delegation workflow', () => {
    const context = publicIdentityContext({instructions: '', memories: []}).memories.at(-1);
    expect(context).toContain(PUBLIC_CONVERSATION_RULE);
    expect(PUBLIC_CONVERSATION_RULE).toContain('Give one short confirmation');
    expect(PUBLIC_CONVERSATION_RULE).toContain('Do not call delegate');
    expect(PUBLIC_CONVERSATION_RULE).toContain('Delegation remains available for actual work');
  });

});
