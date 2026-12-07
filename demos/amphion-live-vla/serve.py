"""Local presentation server. No model, GPU, SSH, simulation or mutable state."""
import argparse
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()

    def payload(self, status, data, head=False):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def route(self, head=False):
        path = unquote(urlsplit(self.path).path)
        if path in ('/health', '/api/runtime/status'):
            self.payload(200, {'mode': 'local_showcase', 'runtime_connected': False, 'model_loaded': False, 'simulation_running': False, 'capabilities': {'historical_playback': True, 'live_action': False, 'live_vqa': False, 'voice_cancel': False}, 'reason': 'REAL_BACKEND_NOT_CONNECTED'}, head)
            return
        if path.startswith('/api/'):
            self.payload(503, {'error': 'REAL_BACKEND_NOT_CONNECTED'}, head)
            return
        relative = Path(path.lstrip('/'))
        allowed_root_files = {'index.html', 'app.js', 'style.css', 'player.mjs', 'evidence.js', 'favicon.ico'}
        target = (ROOT / relative).resolve()
        allowed = path == '/' or (relative.parts and relative.parts[0] in {'assets', 'research'}) or path.lstrip('/') in allowed_root_files
        if not allowed or ROOT not in target.parents and target != ROOT or any(part.startswith('.') or part == '..' for part in relative.parts):
            self.send_error(404)
            return
        if target.is_dir() and not (target / 'index.html').is_file():
            self.send_error(404)
            return
        if head:
            super().do_HEAD()
        else:
            super().do_GET()

    def do_GET(self):
        self.route()

    def do_HEAD(self):
        self.route(head=True)

    def do_POST(self):
        self.close_connection = True
        self.payload(503, {'error': 'REAL_BACKEND_NOT_CONNECTED', 'message': 'This local edition never submits audio or actions to a model.'})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8770)
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), partial(Handler, directory=str(ROOT)))
    print(f'Local showcase: http://127.0.0.1:{args.port}/', flush=True)
    print('Historical playback only. Live model and robot are NOT connected.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
