import {expect, it} from 'vitest';
import {renderMiMoSystemPrompt} from '../harness/hosts/web/service-calls.js';

it('exports the MiMo tools message followed by the system message', () => {
  const tools = [
    {name: 'lookup_order', description: '查询, "订单": 自取', parameters: {
      type: 'object', properties: {order_id: {type: 'string'}}, required: ['order_id'],
    }},
    {name: 'empty', description: '', parameters: {}},
  ];
  expect(renderMiMoSystemPrompt('用中文回答。\n保持简短。', tools)).toBe([
    '<|im_start|>system',
    'You are provided with the following tools:',
    '',
    '<tools>',
    '{"type": "function", "function": {"name": "lookup_order", "description": "查询, \\"订单\\": 自取", "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}}, "required": ["order_id"]}}}',
    '{"type": "function", "function": {"name": "empty", "description": "", "parameters": {}}}',
    '</tools><|im_end|><|im_start|>system',
    '用中文回答。',
    '保持简短。<|im_end|>',
  ].join('\n'));
});

it('preserves the original system text when there are no tools', () => {
  expect(renderMiMoSystemPrompt('  第一行\n\n第二行\n')).toBe(
    '<|im_start|>system\n  第一行\n\n第二行\n<|im_end|>');
});
