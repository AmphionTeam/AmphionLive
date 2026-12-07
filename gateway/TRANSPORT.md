# Worker session transport

The private worker endpoint is `/internal/mux`, with WebSocket subprotocol
`amphionlive.mux.v1`. This endpoint belongs on the private model network, behind
firewall/network policy; it is not an account-authenticated public endpoint.

`WorkerPool` keeps one physical WebSocket per worker URL. Calls use independent
UUIDs and model handler invocations, never shared conversational state or KV.

- Open: JSON `{ "type": "open", "id": "canonical UUID", "protocol": "livecode.opus.v1" }`.
  The protocol may instead be `livecode.pcm.v1` or null for original PCM.
- Admission acknowledgement: JSON `{ "type": "opened", "id": "UUID" }`.
- Text: JSON `{ "type": "data", "id": "UUID", "text": "original session protocol JSON" }`.
- Binary: 16 UUID bytes followed by the original audio packet, unchanged. Opus
  decoding/encoding occurs inside the model's per-session transport adapter.
- Close request or cleanup acknowledgement: JSON `{ "type": "close", "id": "UUID" }`.

A close request does not immediately free the connection-pool slot. The slot is
released after model handler cleanup sends its close acknowledgement. This prevents
a new call from racing a previous call's GPU/context teardown. Each model-side
logical call has a 120-second lifetime. When it ends, handler tasks and model state
are cleaned up; the physical connection stays available for later calls.

Both directions have 32-message per-session inbox bounds, in addition to the
WebSocket message and network-buffer limits. Overflow terminates that logical
session rather than retaining unbounded audio or blocking the demultiplexer on an
inbox. A single shared TCP stream can still experience transport head-of-line
blocking; this is not independent network capacity per logical session.

If a physical connection dies, its active calls fail. New calls reconnect; old
calls and their tool actions are not replayed. Duplicate IDs, unsupported codecs
close the offending physical connection with policy code 1008. Over-capacity
opens reject only the new logical session, preserving existing calls. Unexpected
late frames for an already closed ID are ignored.

The gateway registry retires/drains endpoints independently. It can call
`await pool.close_worker(worker)` to evict an idle retired connection. The method
returns false while any model cleanup acknowledgement is outstanding. Gateway
shutdown must call `await pool.close()`.

CPU-only validation: `python3 -m unittest discover -s gateway -p test_worker_transport.py -v`.
Tests use actual localhost WebSockets, no model weights or GPUs.
