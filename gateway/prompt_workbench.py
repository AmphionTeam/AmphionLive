"""设置 → 我的系统提示词, the parts beyond the account's rule (/auth/prompt-test stays in auth_http.py):

  GET    /auth/prompt-defaults -> {ok, qa, delegation, agent, account_prompt_modes, delegation_replace_supported,
                                   unavailable}   the default prompt text of each layer (prompt_defaults.py)
  GET    /auth/agent-style     -> {ok, style: {text, updated, sha256} | null, max_chars, admin_blocked}
  POST   /auth/agent-style {text} -> same body   400 text_required | text_too_long | invalid_prompt_text
  DELETE /auth/agent-style     -> same body, style null
  GET    /auth/call-prompts    -> {ok, prompts: {qa, delegation: {kind, instructions, updated, length} | null},
                                   kinds: {qa: [...], delegation: [...]}, max_chars, admin_blocked}
  POST   /auth/call-prompts/{qa|delegation} {kind: "replace"|"append", instructions} -> same body
                                   400 text_required | text_too_long | invalid_prompt_text | invalid_prompt_kind
                                   409 prompt_mode_unavailable (a delegation replacement before the model takes it)
  DELETE /auth/call-prompts/{qa|delegation} -> same body (that mode back to its default prompt)

Signed-in accounts only (a personal key gets 403); 404 while the gateway has no account prompts
(DUPLEX_ACCOUNT_PROMPT_TEST). 「服务端 Agent 提示词」 (/auth/agent-style) is the account's whole prompt for the hosted
DSH agent: it replaces the deployment persona (agent-policy.json) on the account's 服务端 Agent calls
(agent_bridge.attach -> session.attach agent_prompt -> hosted/policy.mjs); DELETE goes back to the default. An
admin's 停用 of the account's system prompt stops it as well. Saves and deletes are audited without the text.
"""
from auth_store import AGENT_PROMPT_MAX_CHARS, CALL_PROMPT_MODES, PROMPT_TEST_MAX_CHARS, AuthError
from prompt_defaults import hosted_policy_for

CALL_PROMPTS = "/auth/call-prompts"
PATHS = ("/auth/prompt-defaults", "/auth/agent-style", CALL_PROMPTS) + tuple(f"{CALL_PROMPTS}/{m}" for m in CALL_PROMPT_MODES)


def clean_text(value, limit):
    if not isinstance(value, str) or not value.strip():
        raise AuthError("text_required", 400)
    text = value.strip()
    if len(text) > limit:
        raise AuthError("text_too_long", 400)
    if any(0xD800 <= ord(char) <= 0xDFFF for char in text) or "\0" in text:
        raise AuthError("invalid_prompt_text", 400)
    return text


def style_body(api, user_id):
    return {"ok": True, "style": api.store.agent_style(user_id), "max_chars": AGENT_PROMPT_MAX_CHARS,
            "admin_blocked": api.store.prompt_block(user_id) is not None}


def call_prompts_body(api, user_id):
    defaults = getattr(api.gateway, "prompt_defaults", None)
    delegation_replace = bool(defaults and defaults.delegation_replace_supported(api.gateway.workers))
    return {"ok": True, "prompts": api.store.call_prompts(user_id),
            "kinds": {"qa": ["replace", "append"], "delegation": (["replace"] if delegation_replace else []) + ["append"]},
            "max_chars": PROMPT_TEST_MAX_CHARS, "admin_blocked": api.store.prompt_block(user_id) is not None}


def call_prompts(api, request, response, user):
    if request.method == "GET" and request.path == CALL_PROMPTS:
        return response(200, call_prompts_body(api, user["id"]))
    if request.path == CALL_PROMPTS or request.method not in ("POST", "DELETE"):
        raise AuthError("method_not_allowed", 405)
    api.check_origin(request, required=True)
    call_mode = request.path.rsplit("/", 1)[1]
    if request.method == "DELETE":
        api.store.save_call_prompt(user["id"], call_mode, ip=request.ip)
        return response(200, call_prompts_body(api, user["id"]))
    body = request.json()
    kind = body.get("kind")
    if kind not in ("replace", "append"):
        raise AuthError("invalid_prompt_kind", 400)
    if kind not in call_prompts_body(api, user["id"])["kinds"][call_mode]:  # the model does not take it yet
        raise AuthError("prompt_mode_unavailable", 409)
    text = clean_text(body.get("instructions"), PROMPT_TEST_MAX_CHARS)
    api.store.save_call_prompt(user["id"], call_mode, kind, text, request.ip)
    return response(200, call_prompts_body(api, user["id"]))


def route(api, request, response, not_found):
    """api: the AuthApi; response(status, body) and not_found() build its responses."""
    gateway = api.gateway
    if not getattr(gateway, "prompt_tests_enabled", False):
        return not_found()
    user, _ = api.principal(request, allow_keys=False)
    if request.path.startswith(CALL_PROMPTS):
        return call_prompts(api, request, response, user)
    if request.path == "/auth/prompt-defaults":
        if request.method != "GET":
            raise AuthError("method_not_allowed", 405)
        agents = getattr(gateway, "agents", None)
        policy = hosted_policy_for(agents.runtime, user["id"]) if getattr(agents, "runtime", None) else None
        return response(200, {"ok": True, **gateway.prompt_defaults.view(gateway.workers, hosted_policy=policy)})
    if request.method == "GET":
        return response(200, style_body(api, user["id"]))
    if request.method not in ("POST", "DELETE"):
        raise AuthError("method_not_allowed", 405)
    api.check_origin(request, required=True)
    text = clean_text(request.json().get("text"), AGENT_PROMPT_MAX_CHARS) if request.method == "POST" else None
    api.store.save_agent_style(user["id"], text, request.ip)
    return response(200, style_body(api, user["id"]))
