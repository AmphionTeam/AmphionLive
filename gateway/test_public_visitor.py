"""Service-key exchange does not admit browser/account credentials or mix visitor accounts."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from auth_http import AuthApi, Request
from auth_store import AuthStore, AuthError

class PublicVisitorTest(unittest.TestCase):
    def test_isolation_and_restriction(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"DUPLEX_PUBLIC_SERVICE_USER": "public-service"}):
            root = Path(directory)
            store = AuthStore(root / "auth.db", root / "signing-key", legacy_enabled=False)
            store.create_user("public-service", "Public service")
            key = store.create_key("public-service", "service")[1]
            api = AuthApi(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *a: None)), store, SimpleNamespace(enabled=False), lambda *a, **k: None)
            def exchange(visitor, credential=key):
                return api.public_visitor(Request("POST", "/auth/public/visitor", {"authorization": "Bearer " + credential}, json.dumps({"visitor_id": visitor}).encode(), "127.0.0.1"))
            one = exchange("00000000-0000-0000-0000-000000000001")
            two = exchange("00000000-0000-0000-0000-000000000002")
            a, b = json.loads(one.body), json.loads(two.body)
            self.assertNotEqual(a["user_id"], b["user_id"])
            self.assertEqual(a["user_id"], json.loads(exchange("00000000-0000-0000-0000-000000000001").body)["user_id"])
            self.assertEqual(store.authenticate_bearer(a["access_token"])[0]["id"], a["user_id"])
            self.assertEqual(store.get_user(a["user_id"])["max_sessions"], 1)
            with self.assertRaises(AuthError): exchange("bad")
            with self.assertRaises(AuthError): exchange("00000000-0000-0000-0000-000000000001", store.sign_access("public-service"))
            store.db.close()

if __name__ == '__main__': unittest.main()
