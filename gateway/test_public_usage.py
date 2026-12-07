import asyncio
import os
from types import SimpleNamespace
from unittest.mock import patch
from auth_http import AuthApi, Request
from auth_store import AuthStore, AuthError
import json
import tempfile
import unittest
from pathlib import Path
from public_usage import report

class PublicUsageTest(unittest.TestCase):
    def test_existing_admin_access_required(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            path = root / 'events.jsonl'
            path.write_text(json.dumps({'type': 'visit', 'visitorId': 'visitor'}) + '\n')
            store = AuthStore(root / 'auth.db', root / 'key', legacy_enabled=False)
            store.create_user('admin', 'Admin', role='admin')
            store.create_user('normal', 'Normal')
            api = AuthApi(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *a: None)), store, SimpleNamespace(enabled=False), lambda *a, **k: None)
            def read(token):
                request = Request('GET', '/admin/public-usage', {'authorization': 'Bearer ' + token}, b'', '127.0.0.1')
                return asyncio.run(api.admin_route(request))
            with patch.dict(os.environ, {'DUPLEX_PUBLIC_USAGE_FILE': str(path)}):
                with self.assertRaises(AuthError) as denied:
                    read(store.sign_access('normal'))
                self.assertEqual(denied.exception.code, 'not_admin')
                with self.assertRaises(AuthError) as denied:
                    read(store.create_key('admin', 'admin-key')[1])
                self.assertEqual(denied.exception.code, 'access_token_required')
                response = read(store.sign_access('admin'))
                self.assertEqual(json.loads(response.body)['visitors'], 1)
            store.db.close()

    def test_stats_filters_and_reverse_pagination(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'usage.jsonl'
            events = [{'type':'visit','visitorId':'a'}, {'type':'scene','visitorId':'a','scene':'fourhz'}, {'type':'scene','visitorId':'b','scene':'blank'}, {'type':'session.start','visitorId':'a','sessionId':'s'}, {'type':'session.start','visitorId':'a','sessionId':'s'}]
            events += [{'type':'message','visitorId': 'a' if i < 2 else 'b', 'sessionId':'s','scene':'fourhz' if i < 2 else 'blank','role':'user' if i % 2 == 0 else 'assistant','text':str(i),'at':'2026-12-05T00:00:00Z'} for i in range(4)]
            path.write_text('\n'.join(json.dumps(e) for e in events)+'\n{incomplete')
            stats = report(path)
            self.assertEqual(stats, {'ok':True,'visitors':2,'sessions':1,'messages':4,'scenes':{'fourhz':1,'blank':1}})
            result = report(path, history=True, offset=1, limit=2)
            self.assertEqual(result['total'], 4)
            self.assertEqual([e['text'] for e in result['messages']], ['2','1'])
            filtered = report(path, history=True, visitor='a', scene='fourhz')
            self.assertEqual([e['text'] for e in filtered['messages']], ['1','0'])
            self.assertEqual(report(path, history=True, session='missing')['total'], 0)

if __name__ == '__main__': unittest.main()
