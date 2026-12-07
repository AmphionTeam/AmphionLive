"""The default prompts behind a call, as 设置 → 我的系统提示词 shows them (GET /auth/prompt-defaults).

Every layer that shapes a call, and where its text comes from at runtime:

  voice model, 语音问答 (qa)        the checkpoint's frontend contract ``qa_system_prompt`` (layout.py system_text);
  voice model, 服务端 Agent (delegation)  the contract's ``system_prompt`` + the tool block (``tool_schemas``) + the
                                   ``Saved memories:`` block (the conversation runtime's hosted policy note first,
                                   then the account's memories) - layout.py frontend_system_text / system_ids;
  both modes                       ``Conversation guidelines:`` = the server's --assistant-instructions-file, then the
                                   account's appended rule (account_instructions);
  hosted DSH agent                 hosted/agent-policy.json (persona prefix and suffix, worker.mjs), DSH's built-in
                                   tool and runtime sections between them, or the account's own 「服务端 Agent 提示词」 in place of
                                   the persona prefix and suffix (hosted/policy.mjs).

Source of the voice-model text, best first:
  1. the model itself: a ready worker's ``GET /status`` ``prompt_defaults`` {qa:{text}, delegation:{text},
     guidelines:{text}} (asked of the model team; used as soon as every ready worker reports the same text);
  2. the files the running model release uses, configured here:
       DUPLEX_MODEL_CONTRACT_FILE         the release's config/<frontend_contract>.json the checkpoint names
       DUPLEX_ASSISTANT_INSTRUCTIONS_FILE the same file service.py passes the model (--assistant-instructions-file)
     checked against the contract's own sha256 fields and against the workers' /status
     ``assistant_instructions_sha256``; a mismatch is reported (``verified: false``), never hidden.
  DUPLEX_HOSTED_POLICY_FILE           the deployed hosted image's agent-policy.json.

A whole-prompt replacement for 服务端 Agent calls (prompt_mode replace_delegation, sent as
``account_delegation_system``) is offered only while every ready worker lists ``replace_delegation`` in /status
``account_prompt_modes``; today's model accepts a replacement in qa only.
"""
import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

DELEGATION_REPLACE = "replace_delegation"
GUIDELINES_HEADER = "Conversation guidelines:"   # layout.py system_text
MEMORIES_HEADER = "Saved memories:"              # layout.py saved_memories_block
TEXT_LIMIT = 64 * 1024


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def parse_status(data):
    """The prompt fields of a worker /status document (None for each one it does not report)."""
    modes = data.get("account_prompt_modes")
    defaults = data.get("prompt_defaults")
    instructions = data.get("assistant_instructions_sha256")
    qa_assistant = data.get("qa_assistant_prompt")
    clean = None
    if isinstance(defaults, dict):
        clean = {key: value["text"] for key, value in defaults.items()
                 if key in ("qa", "delegation", "guidelines") and isinstance(value, dict)
                 and isinstance(value.get("text"), str) and len(value["text"]) <= TEXT_LIMIT}
    return {"prompt_modes": tuple(m for m in modes if isinstance(m, str)) if isinstance(modes, list) else None,
            "prompt_defaults": clean or None,
            "instructions_sha256": instructions if isinstance(instructions, str) else None,
            "qa_assistant_prompt": qa_assistant if isinstance(qa_assistant, bool) else None}


def worker_supports(worker, mode):
    """True when this worker said (fresh /status) it accepts the account prompt mode ``mode``."""
    return mode in (getattr(worker, "reported_prompt_modes", None) or ())


def read_text(path, limit=TEXT_LIMIT):
    data = Path(path).read_bytes()
    if len(data) > limit:
        raise ValueError("too large")
    return data.decode("utf-8")


class PromptDefaults:
    def __init__(self, env=None):
        env = os.environ if env is None else env
        self.contract_path = env.get("DUPLEX_MODEL_CONTRACT_FILE") or None
        self.instructions_path = env.get("DUPLEX_ASSISTANT_INSTRUCTIONS_FILE") or None
        self.policy_path = env.get("DUPLEX_HOSTED_POLICY_FILE") or None

    @property
    def configured(self):
        return bool(self.contract_path or self.policy_path)

    # --- capability --------------------------------------------------------------------------
    @staticmethod
    def delegation_replace_supported(workers):
        """Every ready worker accepts a delegation replacement (a call may land on any of them)."""
        ready = [w for w in workers if w.ready is not False]  # not known down
        return bool(ready) and all(worker_supports(w, DELEGATION_REPLACE) for w in ready)

    # --- sources -----------------------------------------------------------------------------
    def contract(self):
        """(contract dict, error) from DUPLEX_MODEL_CONTRACT_FILE, checked like layout.load_contract."""
        if not self.contract_path:
            return None, "not_configured"
        try:
            contract = json.loads(read_text(self.contract_path, 1024 * 1024))
            tools = json.dumps([{"type": "function", "function": s} for s in contract["tool_schemas"]],
                               separators=(",", ":"), ensure_ascii=False)
            if sha256(f"{contract['system_prompt']}\n{tools}") != contract["sha256"] or \
                    sha256(contract["qa_system_prompt"]) != contract["qa_sha256"]:
                return None, "checksum_mismatch"
            return contract, None
        except (OSError, ValueError, KeyError, TypeError):
            return None, "unreadable"

    def instructions(self):
        """(server instructions text, error); no file configured is the model's default: none."""
        if not self.instructions_path:
            return "", None
        try:
            return read_text(self.instructions_path).strip(), None
        except (OSError, ValueError):
            return None, "unreadable"

    def agent_policy(self):
        if not self.policy_path:
            return None, "not_configured"
        try:
            policy = json.loads(read_text(self.policy_path))
            if not isinstance(policy.get("persona_prefix"), str) or not isinstance(policy.get("persona_suffix"), str):
                return None, "unreadable"
            return policy, None
        except (OSError, ValueError, AttributeError):
            return None, "unreadable"

    @staticmethod
    def model_reported(workers):
        """The prompt_defaults every fresh ready worker reports identically, else None."""
        ready = [w for w in workers if w.ready is not False]  # not known down
        reports = [getattr(w, "reported_prompt_defaults", None) for w in ready]
        if not ready or any(r is None for r in reports) or any(r != reports[0] for r in reports):
            return None
        return reports[0]

    # --- the view ----------------------------------------------------------------------------
    @staticmethod
    def entry(text, source, **extra):
        return {"text": text, "sha256": sha256(text), "source": source, **extra}

    def view(self, workers, hosted_policy=None):
        """GET /auth/prompt-defaults body (without ``ok``). hosted_policy: (text, routing mode) or None."""
        workers = list(workers)
        ready = [w for w in workers if w.ready is not False]  # not known down
        supported = self.delegation_replace_supported(workers)
        modes = ["append", "replace_qa"] + ([DELEGATION_REPLACE] if supported else [])
        body = {"account_prompt_modes": modes, "delegation_replace_supported": supported,
                "qa": None, "delegation": None, "agent": None, "unavailable": []}

        reported = self.model_reported(workers)
        guidelines, guidelines_source = None, None
        if reported is not None:
            source = {"kind": "model_status", "verified": True}
            qa, delegation = reported.get("qa"), reported.get("delegation")
            guidelines = reported.get("guidelines", "")
            guidelines_source = source
            tools = None
            contract, _ = self.contract()
            if contract is not None and sha256(contract["system_prompt"]) == sha256(delegation or ""):
                tools = contract["tool_schemas"]
        else:
            contract, error = self.contract()
            if contract is None:
                body["unavailable"].append({"layer": "voice_model", "reason": error})
                qa = delegation = tools = None
            else:
                source = {"kind": "release_file", "file": Path(self.contract_path).name,
                          "protocol": contract.get("protocol"), "contract_sha256": contract["sha256"]}
                qa, delegation, tools = contract["qa_system_prompt"], contract["system_prompt"], contract["tool_schemas"]
            guidelines, error = self.instructions()
            reported_hashes = {getattr(w, "reported_instructions_sha256", None) for w in ready} - {None}
            if guidelines is None:
                body["unavailable"].append({"layer": "guidelines", "reason": error})
            else:
                guidelines_source = {"kind": "release_file" if self.instructions_path else "default_none",
                                     "verified": (reported_hashes == {sha256(guidelines)}) if reported_hashes else None}
            if qa is not None:
                # Only the model can confirm the contract; the instructions hash it does report vouches for the setup.
                source["verified"] = guidelines_source["verified"] if guidelines_source else None
        qa_assistant = {getattr(w, "reported_qa_assistant_prompt", None) for w in ready} == {True}
        tool_view = [{"name": s.get("name"), "description": s.get("description")} for s in tools or []
                     if isinstance(s, dict)]
        if qa is not None:
            # --qa-assistant-prompt servers read the delegation prompt (memory tool only) in voice Q&A as well.
            text = delegation if qa_assistant and delegation is not None else qa
            body["qa"] = self.entry(text, source, guidelines=guidelines,
                                    tools=[t for t in tool_view if t["name"] == "memory"] if qa_assistant else [])
        if delegation is not None:
            body["delegation"] = self.entry(delegation, source, guidelines=guidelines, tools=tool_view,
                                            hosted_policy=hosted_policy and {"text": hosted_policy[0],
                                                                             "routing": hosted_policy[1]})
        if guidelines_source is not None:
            for key in ("qa", "delegation"):
                if body[key] is not None:
                    body[key]["guidelines_source"] = guidelines_source

        policy, error = self.agent_policy()
        if policy is None:
            body["unavailable"].append({"layer": "agent", "reason": error})
        else:
            prefix, suffix = policy["persona_prefix"], policy["persona_suffix"]
            body["agent"] = {"prefix": prefix, "suffix": suffix,
                             "text": f"{prefix}\n\n{suffix}", "sha256": sha256(f"{prefix}\n\n{suffix}"),
                             "source": {"kind": "release_file", "file": Path(self.policy_path).name}}
        return body


def hosted_policy_for(runtime, user_id):
    """(the policy note the conversation runtime puts first in a hosted call's saved memories, routing mode), or None.

    Asked of the running runtime (agent_bridge ConversationRuntime) the way it prepares a real call's session.start."""
    try:
        mode = runtime.config.for_user(user_id)
        link = SimpleNamespace(agent=SimpleNamespace(credential=("hosted",), user=user_id), policy_mode=mode)
        notes = [n for n in runtime.policy_memories(link) if isinstance(n, str)]
        return ("\n".join(notes), mode) if notes else None
    except Exception:  # an older or different runtime: the layer is left out, never guessed
        return None
