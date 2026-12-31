"""Verify one 1.1 adapter and its exact base, then write a native server config."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from amphionlive1.checkpoint import PREVIEW_ADAPTER, checkpoint_metadata, validate_checkpoint

CONFIG = Path(__file__).resolve().parents[1] / 'config'


def _json(path: Path):
    return json.loads(path.read_text(encoding='utf-8'))


def _verify(root: Path, names: set[str], hashes: dict) -> None:
    if set(hashes) != names:
        raise ValueError(f'Incomplete or unexpected file list in {root}')
    for name in sorted(names):
        with (root / name).open('rb') as source:
            digest = hashlib.sha256()
            for block in iter(lambda: source.read(4 * 1024 * 1024), b''):
                digest.update(block)
        if digest.hexdigest() != hashes[name]:
            raise ValueError(f'SHA-256 mismatch for {root / name}')


def prepare(checkpoint: Path, base: Path | None = None) -> dict:
    import yaml

    files = validate_checkpoint(checkpoint)
    if files[0] != PREVIEW_ADAPTER:
        raise ValueError('Expected an AmphionLive 1.1 checkpoint')
    meta = checkpoint_metadata(checkpoint)
    size = meta['thinker_size']
    spec = _json(CONFIG / 'preview_bases.json')[size]
    if meta.get('base_model') != spec['repo'] or meta.get('base_revision') != spec['revision']:
        raise ValueError(f'Unexpected base revision for {size}')
    names = {*files, 'duplex_config.json', 'prompts.json', 'chat_template.jinja',
             'tokenizer.json', 'tokenizer_config.json'}
    if meta['merge']['lower_asr']:
        names.add('asr_lower.safetensors')
    _verify(checkpoint, names, _json(checkpoint / 'weights.json')['sha256'])
    prompts = _json(CONFIG / 'prompts' / '1.1.json')
    if prompts['profiles'][prompts['sizes'][size]] != _json(checkpoint / 'prompts.json'):
        raise ValueError('Use the code revision listed on this checkpoint to reproduce its prompts')

    if base is None:
        from huggingface_hub import snapshot_download

        base = Path(snapshot_download(spec['repo'], revision=spec['revision'],
                                      allow_patterns=list(spec['sha256'])))
    # Reject stale monolithic weights next to shards, or a shard index for another export.
    expected = set(spec['sha256'])
    models = {p.name for p in base.glob('model*.safetensors*') if p.is_file()}
    if models != {name for name in expected if name.startswith('model')}:
        raise ValueError(f'Unexpected set of model files in {base}')
    _verify(base, expected, spec['sha256'])
    cfg = yaml.safe_load((CONFIG / 'model.yaml').read_text(encoding='utf-8'))
    cfg['mimo_path'] = str(base.resolve())
    return cfg


def main():
    import yaml

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkpoint', type=Path, required=True)
    parser.add_argument('--base', type=Path, help='Local base directory. Omit to fetch the pinned HF revision.')
    parser.add_argument('--output', type=Path, required=True, help='Path for a new YAML file')
    args = parser.parse_args()
    cfg = prepare(args.checkpoint, args.base)
    rendered = yaml.safe_dump(cfg, sort_keys=False)
    if args.output.exists() and args.output.read_text(encoding='utf-8') == rendered:
        return
    with args.output.open('x', encoding='utf-8') as target:
        target.write(rendered)


if __name__ == '__main__':
    main()
