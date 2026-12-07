"""设置 → 我的系统提示词: default prompts (prompt_defaults.py), 「助手工作方式」 and delegation replacement
(prompt_workbench.py, auth_gateway.py, agent_bridge.py)."""
import asyncio
import contextlib
import hashlib
import http
import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from agent_bridge import AGENT_PROTOCOL, AgentBridge
import prompt_defaults
from prompt_defaults import PromptDefaults, hosted_policy_for, parse_status, sha256
from test_auth_gateway import ORIGIN, GatewayHarness, manage, new_store, unused_port

QA = "You are a helpful voice assistant. You talk with the user by voice and answer their questions directly."
DELEGATION = "You are the voice of a coding assistant.\nUse delegate for workspace tasks."
TOOLS = [{"name": "delegate", "description": "Hand the request to the agent.", "parameters": {"type": "object"}},
         {"name": "memory", "description": "Save a note.", "parameters": {"type": "object"}}]
H = {"Origin": ORIGIN}


def write_contract(path, qa=QA, delegation=DELEGATION, tools=TOOLS, tamper=False):
    rendered = json.dumps([{"type": "function", "function": s} for s in tools], separators=(",", ":"),
                          ensure_ascii=False)
    contract = {"protocol": "duplex_v5_1", "system_prompt": delegation, "tool_schemas": tools,
                "qa_system_prompt": qa, "sha256": sha256(f"{delegation}\n{rendered}"), "qa_sha256": sha256(qa)}
    if tamper:
        contract["qa_system_prompt"] += " (edited)"
    path.write_text(json.dumps(contract, ensure_ascii=False))
    return path


def worker(ready=True, modes=None, defaults=None, instructions=None, qa_assistant=False):
    return SimpleNamespace(ready=ready, reported_prompt_modes=modes, reported_prompt_defaults=defaults,
                           reported_instructions_sha256=instructions, reported_qa_assistant_prompt=qa_assistant)


class PromptDefaultsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.contract = write_contract(self.dir / "frontend_contract_v5_1.json")
        self.policy = self.dir / "agent-policy.json"
        self.policy.write_text(json.dumps({"persona_prefix": "Prefix {current_time}.", "persona_suffix": "Suffix."}))

    def tearDown(self):
        self.temp.cleanup()

    def defaults(self, **env):
        return PromptDefaults({"DUPLEX_MODEL_CONTRACT_FILE": str(self.contract),
                               "DUPLEX_HOSTED_POLICY_FILE": str(self.policy), **env})

    def test_release_files_are_the_source_until_the_model_reports_its_own(self):
        empty = sha256("")
        view = self.defaults().view([worker(instructions=empty), worker(ready=None, instructions=empty)],
                                    hosted_policy=("策略说明", "model_native"))
        self.assertEqual((view["qa"]["text"], view["qa"]["sha256"]), (QA, sha256(QA)))
        self.assertEqual(view["qa"]["source"], {"kind": "release_file", "file": "frontend_contract_v5_1.json",
                                                "protocol": "duplex_v5_1", "contract_sha256": json.loads(
                                                    self.contract.read_text())["sha256"], "verified": True})
        self.assertEqual(view["qa"]["guidelines"], "")       # no --assistant-instructions-file on the model
        self.assertEqual(view["qa"]["tools"], [])
        self.assertEqual(view["delegation"]["text"], DELEGATION)
        self.assertEqual([t["name"] for t in view["delegation"]["tools"]], ["delegate", "memory"])
        self.assertEqual(view["delegation"]["hosted_policy"], {"text": "策略说明", "routing": "model_native"})
        self.assertEqual(view["agent"]["prefix"], "Prefix {current_time}.")
        self.assertEqual(view["agent"]["text"], "Prefix {current_time}.\n\nSuffix.")
        self.assertEqual((view["account_prompt_modes"], view["delegation_replace_supported"], view["unavailable"]),
                         (["append", "replace_qa"], False, []))

    def test_server_instructions_are_checked_against_what_the_workers_report(self):
        instructions = self.dir / "assistant-instructions.txt"
        instructions.write_text("说话简短。\n")
        good = self.defaults(DUPLEX_ASSISTANT_INSTRUCTIONS_FILE=str(instructions))
        view = good.view([worker(instructions=sha256("说话简短。"))])
        self.assertEqual((view["qa"]["guidelines"], view["qa"]["guidelines_source"]["verified"],
                          view["qa"]["source"]["verified"]), ("说话简短。", True, True))
        view = good.view([worker(instructions=sha256(""))])      # the model runs without the file: say so
        self.assertEqual((view["qa"]["guidelines_source"]["verified"], view["qa"]["source"]["verified"]), (False, False))
        view = good.view([worker()])                              # an older model that reports nothing
        self.assertIsNone(view["qa"]["source"]["verified"])

    def test_broken_or_missing_files_are_reported_never_guessed(self):
        write_contract(self.contract, tamper=True)
        view = self.defaults().view([worker()])
        self.assertIsNone(view["qa"])
        self.assertIsNone(view["delegation"])
        self.assertIn({"layer": "voice_model", "reason": "checksum_mismatch"}, view["unavailable"])
        view = PromptDefaults({}).view([worker()])
        self.assertEqual({u["layer"] for u in view["unavailable"]}, {"voice_model", "agent"})
        self.assertFalse(PromptDefaults({}).configured)

    def test_model_reported_defaults_win_when_every_worker_agrees(self):
        reported = {"qa": "模型自报 QA", "delegation": DELEGATION, "guidelines": "g"}
        view = self.defaults().view([worker(defaults=reported), worker(defaults=dict(reported))])
        self.assertEqual((view["qa"]["text"], view["qa"]["source"]), ("模型自报 QA", {"kind": "model_status",
                                                                                 "verified": True}))
        self.assertEqual(view["delegation"]["guidelines"], "g")
        self.assertEqual(len(view["delegation"]["tools"]), 2)   # the contract file matches the reported prompt
        view = self.defaults().view([worker(defaults=reported), worker(defaults={**reported, "qa": "另一个"})])
        self.assertEqual(view["qa"]["source"]["kind"], "release_file")   # disagreement: fall back to the files

    def test_qa_assistant_prompt_servers_read_the_delegation_prompt_in_qa(self):
        view = self.defaults().view([worker(qa_assistant=True)])
        self.assertEqual(view["qa"]["text"], DELEGATION)
        self.assertEqual([t["name"] for t in view["qa"]["tools"]], ["memory"])

    def test_delegation_replacement_needs_every_live_worker(self):
        supports = PromptDefaults.delegation_replace_supported
        self.assertFalse(supports([]))
        self.assertFalse(supports([worker(modes=("append", "replace_qa"))]))
        self.assertFalse(supports([worker(modes=("replace_delegation",)), worker(modes=None)]))
        self.assertTrue(supports([worker(modes=("replace_delegation",)), worker(ready=False)]))
        view = self.defaults().view([worker(modes=("append", "replace_qa", "replace_delegation"))])
        self.assertEqual(view["account_prompt_modes"], ["append", "replace_qa", "replace_delegation"])

    def test_status_parsing_keeps_only_well_formed_fields(self):
        parsed = parse_status({"account_prompt_modes": ["append", 3, "replace_delegation"],
                               "prompt_defaults": {"qa": {"text": "x"}, "delegation": {"text": 5}, "other": {"text": "y"}},
                               "assistant_instructions_sha256": "abc", "qa_assistant_prompt": False})
        self.assertEqual(parsed, {"prompt_modes": ("append", "replace_delegation"), "prompt_defaults": {"qa": "x"},
                                  "instructions_sha256": "abc", "qa_assistant_prompt": False})
        self.assertEqual(parse_status({}), {"prompt_modes": None, "prompt_defaults": None,
                                            "instructions_sha256": None, "qa_assistant_prompt": None})

    def test_hosted_policy_is_asked_of_the_running_conversation_runtime(self):
        from livecode_conversation.capabilities import HOSTED_CAPABILITIES
        from livecode_conversation.config import RoutingConfig
        from livecode_conversation.legacy import HOSTED_REALTIME_POLICY
        bridge = AgentBridge(SimpleNamespace(), lambda *a, **k: None)
        bridge.runtime.config = RoutingConfig("legacy", 4.0, {"alice": "model_native"})
        self.assertEqual(hosted_policy_for(bridge.runtime, "bob"), (HOSTED_REALTIME_POLICY, "legacy"))
        self.assertEqual(hosted_policy_for(bridge.runtime, "alice"), (HOSTED_CAPABILITIES, "model_native"))
        self.assertIsNone(hosted_policy_for(object(), "alice"))


class WorkbenchGatewayTests(GatewayHarness):
    async def model(self, modes=None):
        """A model with /status (its account prompt modes) that echoes the account prompt hash like batched_server."""
        self.starts = []

        async def handle(ws):
            with contextlib.suppress(ConnectionClosed):
                frame = json.loads(await ws.recv())
                self.starts.append(frame)
                ready = {"type": "session.ready"}
                for field, tag in (("account_qa_system", "qa_system\0"), ("account_delegation_system",
                                                                          "delegation_system\0"),
                                   ("account_instructions", "")):
                    if field in frame:
                        ready["account_prompt_sha256"] = hashlib.sha256((tag + frame[field]).encode()).hexdigest()
                        break
                await ws.send(json.dumps(ready))
                await ws.wait_closed()

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")
            if request.path == "/status":
                return connection.respond(http.HTTPStatus.OK, json.dumps(
                    {"active_sessions": 0, "capacity": 4, "assistant_instructions_sha256": sha256(""),
                     **({"account_prompt_modes": modes} if modes is not None else {})}))
        return serve(handle, "127.0.0.1", 0, process_request=health)

    async def boot(self, port, **extra):
        contract = write_contract(self.dir / "frontend_contract_v5_1.json")
        policy = self.dir / "agent-policy.json"
        policy.write_text((Path(__file__).parent / "hosted/agent-policy.json").read_text())
        await self.start(f"ws://127.0.0.1:{port}=4", DUPLEX_ACCOUNT_PROMPT_TEST=1, DUPLEX_WORKER_STATUS=1,
                         DUPLEX_STATUS_INTERVAL="0.05", DUPLEX_MODEL_CONTRACT_FILE=contract,
                         DUPLEX_HOSTED_POLICY_FILE=policy, **extra)
        self.key = self.add_user("alice")
        self.add_user("bob")
        manage(self.dir, "user", "add", "root", "--name", "Root")
        manage(self.dir, "user", "set-role", "root", "admin")
        store = new_store(self.dir)
        self.alice, self.root = store.sign_access("alice"), store.sign_access("root")
        self.hosted = store.sign_hosted("alice", "srv-aaaaaaaaaaaaaaaaaaaaaaaa")
        store.db.close()
        self.secrets += [self.alice, self.root, self.hosted]
        await asyncio.sleep(0.2)   # a /status poll

    async def call(self, mode="qa", **extra):
        async with self.ws(self.alice) as ws:
            await ws.send(json.dumps({"type": "session.start", "mode": mode, **extra}))
            ready = json.loads(await asyncio.wait_for(ws.recv(), 5))
            return self.starts[-1], ready

    async def test_defaults_endpoint_serves_the_configured_text_to_signed_in_accounts(self):
        async with await self.model() as server:
            await self.boot(server.sockets[0].getsockname()[1])
            status, _, body = await self.request("GET", "/auth/prompt-defaults", self.alice)
            self.assertEqual(status, 200, body)
            self.assertEqual((body["qa"]["text"], body["delegation"]["text"]), (QA, DELEGATION))
            self.assertTrue(body["qa"]["source"]["verified"])           # the worker's instructions hash matches
            self.assertIn("This is a voice conversation:", body["agent"]["prefix"])
            self.assertEqual(body["delegation"]["hosted_policy"]["routing"], "legacy")
            self.assertFalse(body["delegation_replace_supported"])
            self.assertEqual((await self.request("GET", "/auth/prompt-defaults", self.key))[0], 403)
            self.assertEqual((await self.request("GET", "/auth/prompt-defaults"))[0], 401)
            self.assertEqual((await self.request("POST", "/auth/prompt-defaults", self.alice, {}, H))[0], 405)

    async def test_delegation_replacement_waits_for_the_model(self):
        path, text = "/auth/prompt-test", "你是我的语音助手。需要查资料时交给 delegate。"
        async with await self.model(modes=["append", "replace_qa"]) as server:
            await self.boot(server.sockets[0].getsockname()[1])
            status, _, body = await self.request("GET", path, self.alice)
            self.assertEqual(body["modes"], ["append", "replace_qa"])
            status, _, body = await self.request("POST", path, self.alice, {"instructions": text,
                                                 "prompt_mode": "replace_delegation", "apply_to_calls": True}, H)
            self.assertEqual((status, body.get("error")), (409, "prompt_mode_unavailable"))
            self.assertIsNone((await self.request("GET", path, self.alice))[2]["profile"])
            start, _ = await self.call("delegation", account_delegation_system="forged")
            self.assertNotIn("account_delegation_system", start)        # a client can never set it

        async with await self.model(modes=["append", "replace_qa", "replace_delegation"]) as server:
            await self.start(f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}=4", DUPLEX_ACCOUNT_PROMPT_TEST=1,
                             DUPLEX_WORKER_STATUS=1, DUPLEX_STATUS_INTERVAL="0.05")
            await asyncio.sleep(0.2)
            status, _, defaults = await self.request("GET", "/auth/prompt-defaults", self.alice)
            self.assertTrue(defaults["delegation_replace_supported"])
            status, _, body = await self.request("POST", path, self.alice, {"instructions": text,
                                                 "prompt_mode": "replace_delegation", "apply_to_calls": True}, H)
            self.assertEqual(status, 200, body)
            self.assertEqual(body["profile"]["sha256"], sha256("delegation_system\0" + text))
            start, ready = await self.call("delegation")
            self.assertEqual(start.get("account_delegation_system"), text)
            self.assertEqual(start.get("mode"), "delegation")
            self.assertNotIn("account_instructions", start)
            self.assertEqual(ready["account_prompt_sha256"], body["profile"]["sha256"])
            start, ready = await self.call("qa")                         # voice Q&A keeps its default
            self.assertNotIn("account_delegation_system", start)
            self.assertNotIn("account_prompt_sha256", ready)
            # A prompt-lab trial of a delegation replacement in a Q&A call is refused, not silently dropped.
            async with self.ws(self.alice) as ws:
                await ws.send(json.dumps({"type": "session.start", "mode": "qa",
                                          "prompt_test_sha256": body["profile"]["sha256"]}))
                await self.expect_error(ws, "prompt_test_unavailable")

    async def test_agent_prompt_reaches_only_the_hosted_agent_and_follows_the_admin_block(self):
        path, text = "/auth/agent-style", "你是我的出行助手。回答先给结论，再说依据；不确定就直说。" * 300   # ~9000 chars
        async with await self.model() as server:
            await self.boot(server.sockets[0].getsockname()[1])
            status, _, body = await self.request("GET", path, self.alice)
            self.assertEqual((status, body["style"], body["max_chars"], body["admin_blocked"]), (200, None, 16000, False))
            for bad, code in (({"text": " "}, "text_required"), ({"text": "长" * 16001}, "text_too_long"),
                              ({"text": "a\0b"}, "invalid_prompt_text")):
                status, _, body = await self.request("POST", path, self.alice, bad, H)
                self.assertEqual((status, body["error"]), (400, code))
            self.assertEqual((await self.request("POST", path, self.alice, {"text": text}))[0], 403)  # no Origin
            self.assertEqual((await self.request("POST", path, self.key, {"text": text}, H))[0], 403)
            status, _, body = await self.request("POST", path, self.alice, {"text": f"  {text}\n"}, H)
            self.assertEqual((status, body["style"]["text"]), (200, text))

            async def attach(token=self.hosted, agent_id="srv-aaaaaaaaaaaaaaaaaaaaaaaa"):
                async with connect(f"ws://127.0.0.1:{self.port}/agent",
                                   additional_headers={"Authorization": "Bearer " + token},
                                   subprotocols=[AGENT_PROTOCOL]) as agent:
                    await agent.send(json.dumps({"type": "agent.hello", "agent_id": agent_id, "name": "c",
                                                 "workspace": "w"}))
                    self.assertEqual(json.loads(await agent.recv())["type"], "agent.ready")
                    async with self.ws(self.alice) as voice:
                        await voice.send(json.dumps({"type": "session.start", "mode": "delegation",
                                                     "agent_id": agent_id}))
                        attached = json.loads(await asyncio.wait_for(agent.recv(), 5))
                        await agent.send(json.dumps({"type": "session.memories", "session_id": attached["session_id"],
                                                     "memories": []}))
                        json.loads(await asyncio.wait_for(voice.recv(), 5))
                        return attached

            attached = await attach()
            self.assertEqual((attached["type"], attached.get("agent_prompt")), ("session.attach", text))
            self.assertNotIn("agent_prompt", self.starts[-1])             # the voice model never gets it

            # A computer of the user's own (not the hosted agent) never receives it.
            ticket = (await self.request("POST", "/auth/ws-ticket", self.alice, {"purpose": "agent"}))[2]["ticket"]
            async with connect(f"ws://127.0.0.1:{self.port}/agent?ticket={ticket}", subprotocols=[AGENT_PROTOCOL]) as pc:
                await pc.send(json.dumps({"type": "agent.hello", "agent_id": "pc-1", "name": "pc", "workspace": "w"}))
                self.assertEqual(json.loads(await pc.recv())["type"], "agent.ready")
                async with self.ws(self.alice) as voice:
                    await voice.send(json.dumps({"type": "session.start", "mode": "delegation", "agent_id": "pc-1"}))
                    attached = json.loads(await asyncio.wait_for(pc.recv(), 5))
                    self.assertNotIn("agent_prompt", attached)

            # Admin: the text in the review (audited) and one 停用 for both of the account's texts.
            status, _, page = await self.request("GET", "/admin/users?q=alice", self.root)
            self.assertEqual(page["users"][0]["system_prompt"]["agent_style_length"], len(text))
            status, _, detail = await self.request("GET", "/admin/users/alice/system-prompt", self.root)
            self.assertEqual((detail["agent_style"], detail["profile"]), (text, None))
            await self.request("POST", "/admin/users/alice/system-prompt-block", self.root, {}, H)
            self.assertTrue((await self.request("GET", path, self.alice))[2]["admin_blocked"])
            self.assertNotIn("agent_prompt", await attach())
            await self.request("POST", "/admin/users/alice/system-prompt-restore", self.root, {}, H)
            self.assertEqual((await attach()).get("agent_prompt"), text)

            status, _, body = await self.request("DELETE", path, self.alice, None, H)
            self.assertEqual((status, body["style"]), (200, None))
            self.assertNotIn("agent_prompt", await attach())
            status, _, audit = await self.request("GET", "/admin/audit?user=alice&limit=200", self.root)
            entries = [e for e in audit["entries"] if e["action"].startswith("agent_style.")]
            self.assertEqual({e["action"] for e in entries}, {"agent_style.save", "agent_style.delete"})
            self.assertNotIn(text, json.dumps(audit, ensure_ascii=False))   # lengths only, never the text

    async def test_call_prompts_per_mode_reach_their_own_calls(self):
        path = "/auth/call-prompts"
        whole, extra = "你是我的语音助手，回答不超过两句。", "交给服务端 Agent 前先复述一遍任务。"
        async with await self.model(modes=["append", "replace_qa"]) as server:
            await self.boot(server.sockets[0].getsockname()[1])
            status, _, body = await self.request("GET", path, self.alice)
            self.assertEqual((status, body["prompts"], body["max_chars"], body["admin_blocked"]),
                             (200, {"qa": None, "delegation": None}, 4000, False))
            self.assertEqual(body["kinds"], {"qa": ["replace", "append"], "delegation": ["append"]})
            for bad, code, want in (({"kind": "replace", "instructions": " "}, "text_required", 400),
                                    ({"kind": "swap", "instructions": "x"}, "invalid_prompt_kind", 400),
                                    ({"kind": "replace", "instructions": "a" * 4001}, "text_too_long", 400)):
                status, _, body = await self.request("POST", path + "/qa", self.alice, bad, H)
                self.assertEqual((status, body["error"]), (want, code))
            status, _, body = await self.request("POST", path + "/delegation", self.alice,
                                                 {"kind": "replace", "instructions": whole}, H)
            self.assertEqual((status, body["error"]), (409, "prompt_mode_unavailable"))
            self.assertEqual((await self.request("POST", path + "/qa", self.alice,
                                                 {"kind": "replace", "instructions": whole}))[0], 403)  # no Origin
            self.assertEqual((await self.request("POST", path + "/qa", self.key,
                                                 {"kind": "replace", "instructions": whole}, H))[0], 403)
            self.assertEqual((await self.request("POST", path, self.alice, {}, H))[0], 405)
            self.assertEqual((await self.request("GET", path + "/agent", self.alice))[0], 404)
            await self.request("POST", path + "/qa", self.alice, {"kind": "replace", "instructions": f" {whole}\n"}, H)
            status, _, body = await self.request("POST", path + "/delegation", self.alice,
                                                 {"kind": "append", "instructions": extra}, H)
            self.assertEqual(status, 200, body)
            self.assertEqual({m: (e["kind"], e["instructions"]) for m, e in body["prompts"].items()},
                             {"qa": ("replace", whole), "delegation": ("append", extra)})

            start, ready = await self.call("qa")
            self.assertEqual((start.get("account_qa_system"), start.get("account_instructions")), (whole, None))
            self.assertEqual(ready["account_prompt_sha256"], sha256("qa_system\0" + whole))
            start, ready = await self.call("delegation")
            self.assertEqual((start.get("account_instructions"), start.get("account_qa_system")), (extra, None))
            self.assertEqual(start.get("mode"), "delegation")
            self.assertEqual(ready["account_prompt_sha256"], sha256(extra))

            # Admin sees both, and one 停用 stops both.
            status, _, page = await self.request("GET", "/admin/users?q=alice", self.root)
            self.assertEqual(page["users"][0]["system_prompt"]["call_prompts"],
                             {"qa": {"kind": "replace", "length": len(whole)},
                              "delegation": {"kind": "append", "length": len(extra)}})
            status, _, detail = await self.request("GET", "/admin/users/alice/system-prompt", self.root)
            self.assertEqual(detail["call_prompts"]["qa"]["instructions"], whole)
            await self.request("POST", "/admin/users/alice/system-prompt-block", self.root, {}, H)
            self.assertTrue((await self.request("GET", path, self.alice))[2]["admin_blocked"])
            for mode in ("qa", "delegation"):
                start, ready = await self.call(mode)
                self.assertFalse({"account_qa_system", "account_instructions"} & set(start), mode)
            await self.request("POST", "/admin/users/alice/system-prompt-restore", self.root, {}, H)

            # 恢复默认 for one mode leaves the other.
            status, _, body = await self.request("DELETE", path + "/qa", self.alice, None, H)
            self.assertEqual((body["prompts"]["qa"], body["prompts"]["delegation"]["instructions"]), (None, extra))
            start, ready = await self.call("qa")
            self.assertNotIn("account_qa_system", start)
            self.assertNotIn("account_prompt_sha256", ready)
            status, _, audit = await self.request("GET", "/admin/audit?user=alice&limit=200", self.root)
            self.assertIn("call_prompt.delete", {e["action"] for e in audit["entries"]})
            self.assertNotIn(whole, json.dumps(audit, ensure_ascii=False))

    async def test_hidden_without_account_prompts(self):
        async with await self.model() as server:
            await self.start(f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}=4")
            self.add_user("carol")
            store = new_store(self.dir)
            carol = store.sign_access("carol")
            store.db.close()
            self.secrets.append(carol)
            for path in ("/auth/prompt-defaults", "/auth/agent-style", "/auth/call-prompts"):
                self.assertEqual((await self.request("GET", path, carol))[0], 404, path)


if __name__ == "__main__":
    unittest.main()
