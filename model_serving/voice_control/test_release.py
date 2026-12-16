"""Offline checks for the pinned merged VoiceControl release and CLI."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

if __package__:
    from . import runtime, server
else:
    import runtime
    import server


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name).resolve()
        self.encoder = self.path / runtime.ENCODER_FILE
        self.encoder.write_bytes(b"encoder")
        self.shard = "model-00001-of-00001.safetensors"
        for name in ("audio_proj.safetensors", "heads.safetensors", self.shard,
                     "tokenizer.json", "tokenizer_config.json", "chat_template.jinja"):
            (self.path / name).write_bytes(b"test")
        self.save("model.safetensors.index.json", {"weight_map": {"model.embed_tokens.weight": self.shard}})
        self.config = dict(model_type="qwen3_5_text", vocab_size=248320, hidden_size=4096, num_hidden_layers=32,
                           intermediate_size=12288, dtype="bfloat16")
        self.save("config.json", self.config)
        search = patch.object(sys, "path", [str(runtime.SERVING), *sys.path])
        search.start()
        self.addCleanup(search.stop)
        from amphionlive1.checkpoint import RELEASE_FRONTEND_CONTRACT_SHA256
        self.meta = dict(notalk=dict(format=runtime.FORMAT, order="tool_first", audio_frame_ms=80,
                                    yield_during_generation="learned_null"),
                         train_speech=False, fused_call_after_reply=False, step=10000, header_frames=0,
                         user_frame_lag=1, frontend_contract="frontend_contract_v5_1.json",
                         frontend_contract_sha256=RELEASE_FRONTEND_CONTRACT_SHA256)
        self.save("duplex_config.json", self.meta)
        self.hub = MagicMock()
        self.hub.snapshot_download.return_value = str(self.path)
        self.hub.hf_hub_download.return_value = str(self.encoder)
        self.heads = {"null_hidden": True}
        self.archive = MagicMock()
        self.archive.safe_open.return_value.__enter__.return_value.metadata.side_effect = lambda: {
            "state_dict_layout": "module_name.tensor_name", "yield_audio_config": json.dumps(self.heads)}
        modules = patch.dict(sys.modules, {"huggingface_hub": self.hub, "safetensors": self.archive})
        modules.start()
        self.addCleanup(modules.stop)

    def save(self, name, data):
        (self.path / name).write_text(json.dumps(data), encoding="utf-8")

    def test_download_and_offline_paths(self):
        for offline in (False, True):
            with self.subTest(offline=offline):
                path, meta, cfg = runtime.resolve_checkpoint(local_files_only=offline)
                self.assertEqual((path, meta), (self.path, self.meta))
                self.assertEqual(Path(cfg["encoder_path"]), self.encoder)
                self.assertEqual(cfg["att_context_size"], [56, 1])
                self.assertNotIn("mimo_path", cfg)
                self.hub.snapshot_download.assert_called_with(
                    repo_id=runtime.REPO_ID, revision=runtime.REVISION,
                    allow_patterns=["*.json", "*.jinja", "*.safetensors"], local_files_only=offline)
                self.hub.hf_hub_download.assert_called_with(
                    repo_id=runtime.ENCODER_REPO, filename=runtime.ENCODER_FILE, revision=runtime.ENCODER_REVISION,
                    local_files_only=offline)

    def test_local_release_does_not_contact_the_hub(self):
        path, _, _ = runtime.resolve_checkpoint(checkpoint=self.path, encoder=self.encoder)
        self.assertEqual(path, self.path)
        self.assertFalse(self.hub.mock_calls)
        self.encoder.unlink()
        with self.assertRaisesRegex(FileNotFoundError, "Nemotron"):
            runtime.resolve_checkpoint(checkpoint=self.path, encoder=self.encoder)

    def test_download_only_has_no_key_socket_or_gpu_requirement(self):
        output = io.StringIO()
        with patch.dict(os.environ, {}, clear=True), patch.object(server, "listener") as listen, \
                patch.object(runtime, "VoiceControl") as load, contextlib.redirect_stdout(output):
            server.main(["--download-only", "--local-files-only", "--revision", "test-revision"])
        self.assertIn("step 10000", output.getvalue())
        self.assertEqual(self.hub.snapshot_download.call_args.kwargs["revision"], "test-revision")
        self.assertTrue(self.hub.hf_hub_download.call_args.kwargs["local_files_only"])
        listen.assert_not_called()
        load.assert_not_called()

    def test_desktop_launch_preserves_original_role_unless_requested(self):
        for flags, expected in (([], "original"), (["--identity", "amphionlive"], "amphionlive")):
            with self.subTest(flags=flags), patch.dict(os.environ, {"AMPHION_TOKEN": "a" * 32}), \
                    patch.object(server, "listener"), patch.object(runtime, "VoiceControl") as load, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                server.main(["--desktop-prompt", "--fast-start", *flags])
                self.assertEqual(load.call_args.kwargs["identity"], expected)
                self.assertTrue(load.call_args.kwargs["desktop_prompt"])
                self.assertTrue(load.call_args.kwargs["fast_start"])
                self.assertIn("identity=" + expected, output.getvalue())

    def test_missing_shard_fails_before_encoder_download(self):
        (self.path / self.shard).unlink()
        with self.assertRaisesRegex(FileNotFoundError, self.shard):
            runtime.resolve_checkpoint()
        self.hub.hf_hub_download.assert_not_called()

    def test_wrong_profile_or_heads(self):
        for changes in (dict(train_speech=True), dict(fused_call_after_reply=True), dict(step=0),
                        dict(header_frames=1), dict(user_frame_lag=0), dict(frontend_contract_sha256="bad"),
                        dict(notalk=dict(self.meta["notalk"], order="speech_first"))):
            self.save("duplex_config.json", dict(self.meta, **changes))
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                runtime.resolve_checkpoint()
        self.save("duplex_config.json", self.meta)
        self.heads["null_hidden"] = False
        with self.assertRaisesRegex(ValueError, "null"):
            runtime.resolve_checkpoint()
        self.hub.hf_hub_download.assert_not_called()

    def test_wrong_backbone(self):
        for changes in (dict(dtype="float16"), dict(hidden_size=2048), dict(quantization_config={"bits": 4})):
            self.save("config.json", dict(self.config, **changes))
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, "BF16"):
                runtime.resolve_checkpoint()

    def test_invalid_server_options_do_not_start_a_download(self):
        for args, key in [([], ""), ([], " " * 24), (["--port", "65536"], "x" * 24),
                          (["--run", "r", "--download-only"], ""),
                          (["--checkpoint", "c", "--revision", "rev"], ""),
                          (["--run", "r", "--checkpoint", "c", "--encoder", "e"], "")]:
            with self.subTest(args=args), patch.dict(os.environ, AMPHION_TOKEN=key), \
                    contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                server.main(args)
        self.assertFalse(self.hub.mock_calls)
