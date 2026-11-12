"""Versioned fusion-free checkpoint layout."""
def interleave_config(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {'version', 'text_tokens', 'audio_frames'}:
        raise ValueError('invalid duplex_interleave configuration')
    out = {'version': 1, 'text_tokens': 6, 'audio_frames': 12, **value}
    if out['version'] != 1 or any(type(out[k]) is not int or out[k] <= 0 for k in out):
        raise ValueError('duplex_interleave needs version 1 and positive integer chunk sizes')
    return out

