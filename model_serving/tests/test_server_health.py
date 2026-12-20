"""The local Web client checks readiness without starting a voice session."""
from types import SimpleNamespace

from amphionlive1.server import Server


def test_health_probe():
    server = Server.__new__(Server)
    connection = SimpleNamespace(respond=lambda status, body: (status, body))

    def probe(path):
        return server.process_request(connection, SimpleNamespace(path=path))

    server.talker = None  # inline
    assert probe('/healthz') == (200, 'ready\n')
    server.talker = SimpleNamespace(process=SimpleNamespace(is_alive=lambda: True))
    assert probe('/healthz?check=1') == (200, 'ready\n')
    server.talker.process.is_alive = lambda: False
    assert probe('/healthz')[0] == 503
    assert probe('/') is None
    assert probe('/healthz-extra') is None
