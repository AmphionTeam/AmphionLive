"""Wire codecs live at the model boundary; gateways forward compressed packets unchanged."""
import json
import os

OPUS_PROTOCOL = 'livecode.opus.v1'
PCM_PROTOCOL = 'livecode.pcm.v1'
DOWN_FRAME_BYTES = 960 * 2


def opus_available():
    if os.environ.get('DUPLEX_OPUS', '1') == '0':
        return False
    try:
        import av
    except ImportError:
        return False
    return 'libopus' in av.codecs_available


def select_subprotocol(connection, offered):
    if (getattr(getattr(connection, 'request', None), 'path', '').split('?', 1)[0] == '/internal/mux'
            and 'amphionlive.mux.v1' in offered):
        return 'amphionlive.mux.v1'
    if OPUS_PROTOCOL in offered and opus_available():
        return OPUS_PROTOCOL
    return PCM_PROTOCOL if PCM_PROTOCOL in offered else None


class OpusCodec:
    """Per-session Opus state: uplink decoder (to 16 kHz PCM16) and downlink encoder (48 kHz, 20 ms)."""

    def __init__(self, down_bitrate=32000, complexity=5):
        import av
        from av.audio.frame import AudioFrame
        from av.audio.resampler import AudioResampler
        self.av, self.AudioFrame = av, AudioFrame
        self.decoder = av.CodecContext.create("libopus", "r")
        self.decoder.layout = "mono"
        self.decoder.format = "s16"
        self.resampler = AudioResampler(format="s16", layout="mono", rate=16000)
        self.encoder = av.CodecContext.create("libopus", "w")
        self.encoder.sample_rate, self.encoder.layout, self.encoder.format = 48000, "mono", "s16"
        self.encoder.bit_rate = down_bitrate
        self.encoder.options = {"application": "voip", "frame_duration": "20", "vbr": "on",
                                "compression_level": str(complexity)}
        self.encoder.open()
        self.pending = bytearray()
        self.pts = 0

    def decode(self, packet):
        """One Opus packet -> PCM16 LE 16 kHz mono bytes (may be empty while the resampler primes)."""
        out = bytearray()
        for frame in self.decoder.decode(self.av.Packet(packet)):
            frame.pts = None
            for resampled in self.resampler.resample(frame):
                out += bytes(resampled.planes[0])[:resampled.samples * 2]
        return bytes(out)

    def encode(self, pcm):
        """48 kHz PCM16 -> list of 20 ms Opus packets; a trailing partial frame waits for more audio."""
        self.pending += pcm
        packets = []
        while self.has_frame():
            packets += self.encode_next()
        return packets

    def has_frame(self):
        return len(self.pending) >= DOWN_FRAME_BYTES

    def encode_next(self):
        """Encode one complete pending 20 ms frame (send it before encoding the next one)."""
        chunk = bytes(self.pending[:DOWN_FRAME_BYTES])
        del self.pending[:DOWN_FRAME_BYTES]
        return self._encode_frame(chunk)

    def _encode_frame(self, chunk):
        frame = self.AudioFrame(format="s16", layout="mono", samples=len(chunk) // 2)
        frame.sample_rate = 48000
        frame.pts = self.pts
        self.pts += len(chunk) // 2
        frame.planes[0].update(chunk)
        return [bytes(p) for p in self.encoder.encode(frame)]

    def drop_partial(self):
        self.pending.clear()

    def flush_partial(self):
        """Pad the trailing partial frame with silence and encode it (end of a reply)."""
        if not self.pending:
            return []
        chunk = bytes(self.pending) + bytes(DOWN_FRAME_BYTES - len(self.pending))
        self.pending.clear()
        return self._encode_frame(chunk)


class OpusTransport:
    """Present PCM to inference while keeping raw Opus on the network, one codec per call."""

    def __init__(self, websocket):
        self.websocket = websocket
        self.codec = OpusCodec()

    def __getattr__(self, name):
        return getattr(self.websocket, name)

    async def recv(self):
        while True:
            message = await self.websocket.recv()
            if not isinstance(message, bytes):
                return message
            try:
                decoded = self.codec.decode(message)
            except self.codec.av.error.FFmpegError:
                # A malformed audio packet must never reach inference as PCM.
                await self.websocket.close(code=1007, reason='invalid Opus packet')
                raise
            if decoded:
                return decoded

    def __aiter__(self):
        return self

    async def __anext__(self):
        from websockets.exceptions import ConnectionClosedOK
        try:
            return await self.recv()
        except ConnectionClosedOK:
            raise StopAsyncIteration from None

    async def send(self, message):
        if isinstance(message, bytes):
            self.codec.pending += message
            while self.codec.has_frame():
                for packet in self.codec.encode_next():
                    await self.websocket.send(packet)
            return
        try:
            kind = json.loads(message).get('type')
        except (ValueError, AttributeError):
            kind = None
        if kind == 'yield':
            self.codec.drop_partial()
        elif kind == 'reply.done':
            for packet in self.codec.flush_partial():
                await self.websocket.send(packet)
        await self.websocket.send(message)


def model_transport(websocket):
    return OpusTransport(websocket) if getattr(websocket, 'subprotocol', None) == OPUS_PROTOCOL else websocket
