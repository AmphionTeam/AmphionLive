"""Collect the service-call stores of duplex_service_calls_v1 (one system prompt per store) for the web demo.

Each store keeps its instructions, its tools, how its calls open, and real tool results from its training sessions,
which the page's mock backend answers with (lookup_order: the customers seen in its calls; place_order and
submit_return: the result shape the store's sessions got).

Usage: build_service_scenarios.py OUT.json CONTRACT.json, the contract the served checkpoint was trained on
(model_serving/config/frontend_contract_v5_1.json for the V4.2 runs).
"""
import collections
import glob
import json
import random
import re
import sys

BASE = '/F00120260003/flexislm_project/jiaqi/Duplex/duplex_service_calls_v1'
MAX_CUSTOMERS = 4


def title(instructions: str, lang: str) -> str:
    first = instructions.strip().splitlines()[0]
    if lang == 'zh':
        m = (re.match(r'你是(.+?)的', first) or re.match(r'你现在接听(.+?)的', first)
             or re.match(r'这通电话打到了(.+?)，', first) or re.match(r'这是(.+?)的', first))
    else:
        m = re.search(r'(?:for|is|to|at) (?:the )?([A-Z][\w\'&]*(?: (?:&|[A-Z][\w\'&]*))*)', first)
    return m.group(1).strip() if m else first[:40]


def main(out_path, contract_path):
    contract = json.load(open(contract_path, encoding='utf-8'))
    stores = {}
    for ds in ('order_v1', 'returns_v1'):
        for split in ('train', 'test'):
            for path in sorted(glob.glob(f'{BASE}/{ds}/{split}/*/timeline.jsonl')):
                for line in open(path, encoding='utf-8'):
                    d = json.loads(line)
                    meta = d.get(ds) or {}
                    key = (ds, meta['store_id'])
                    s = stores.get(key)
                    if s is None:
                        s = stores[key] = {
                            'id': f"{ds.split('_')[0]}-{meta['store_id']}", 'kind': ds.split('_')[0],
                            'store_id': meta['store_id'], 'split': split, 'lang': d['lang'],
                            'instructions': d['instructions'].strip(), 'tools': d['session_tools'],
                            'sessions': 0, 'caller_first': 0, 'outcomes': collections.Counter(),
                            'customers': {}, 'results': collections.defaultdict(list)}
                    assert s['instructions'] == d['instructions'].strip(), key
                    s['sessions'] += 1
                    s['caller_first'] += bool(meta.get('caller_first'))
                    s['outcomes'][meta.get('outcome')] += 1
                    calls = {}
                    for it in d['items']:
                        if it.get('kind') == 'tool_call':
                            calls[it['name']] = it.get('arguments') or {}
                        elif it.get('kind') == 'tool_result':
                            name = it.get('tool')
                            try:
                                result = json.loads(it['text'])
                            except ValueError:
                                continue
                            args = calls.get(name) or {}
                            if name == 'lookup_order' and result.get('found'):
                                orders = result.get('orders') or [result['order']]
                                phone = str(args.get('phone') or '')
                                if phone and len(s['customers']) < MAX_CUSTOMERS and phone not in s['customers']:
                                    s['customers'][phone] = orders
                            elif name in ('place_order', 'submit_return') and result.get('status') == 'ok':
                                if name == 'place_order':
                                    shape = args.get('fulfillment') or 'pickup'
                                    if 'scheduled_for' in result:
                                        shape += '-scheduled'
                                else:
                                    shape = f"{args.get('resolution')}-{args.get('return_method') or args.get('method')}"
                                if len(s['results'][f'{name}:{shape}']) < 3:
                                    s['results'][f'{name}:{shape}'].append(result)
    out = []
    for (ds, _), s in sorted(stores.items(), key=lambda kv: (kv[1]['lang'], kv[1]['kind'], kv[1]['split'] != 'train',
                                                           kv[1]['store_id'])):
        s['name'] = title(s['instructions'], s['lang'])
        s['greet_first'] = round(1 - s['caller_first'] / s['sessions'], 3)
        s['outcomes'] = dict(s['outcomes'].most_common())
        s['customers'] = [{'phone': p, 'orders': o} for p, o in s['customers'].items()]
        s['results'] = dict(s['results'])
        del s['caller_first']
        out.append(s)
    # What the model reads besides a store's own text: the contract's prompt (then a blank line and the store's
    # instructions, as training writes them) and its tools (delegate, memory), then the store's tools.
    prompt = {'contract': contract_path.rsplit('/', 1)[-1], 'contract_sha256': contract['sha256'],
              'system_prompt': contract['system_prompt'], 'tools': contract['tool_schemas']}
    json.dump({'source': 'duplex_service_calls_v1', 'prompt': prompt, 'stores': out}, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    by = collections.Counter((s['lang'], s['kind'], s['split']) for s in out)
    print(len(out), dict(by))
    random.seed(0)
    for s in random.sample(out, 6):
        print(s['id'], s['lang'], s['split'], repr(s['name']), s['sessions'], s['greet_first'], len(s['customers']),
              sorted(s['results']))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
