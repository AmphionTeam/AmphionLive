"""我的通话: a signed-in account's own recorded calls, hop by hop (the same analysis as 管理 → 通话, call_analysis.py).

  GET /auth/calls?since=&until=&mode=&flag=&limit=&cursor=
      -> {ok, items:[...list fields without worker/model], next_cursor, total, archive_error, flag_labels}
  GET /auth/calls/{record_id}
      -> {ok, call:{...}}   404 not_found for a call that is not the caller's (never 403: no hint that it exists)

Who: an access token (lcv1.) of an active account; personal keys and hosted credentials get 403. Every account sees
its own calls only; admins use /admin/calls for everyone's. The user view keeps what the user said and heard, what was
handed to the 服务端 Agent (with the conversation context it carried), the tools it used and the result; it leaves
out engineering detail: raw payloads, source files and lines, the model's checkpoint, the worker address and the
prompt text the agent sent to its own model. 404 while call recording is off.
"""
import asyncio

from auth_store import AuthError

PATH = "/auth/calls"
LIST_HIDDEN = ("worker", "model", "client", "agent", "purged_at")
DETAIL_HIDDEN = LIST_HIDDEN + ("stats", "bytes_in", "bytes_out", "trace_lines", "trace_dropped", "decode", "recording",
                               "frames", "thresholds", "transcript_dropped", "t0")
EVENT_KEYS = ("id", "t", "from", "to", "type", "summary", "turn", "call_id")
# what the agent tells its own model (system prompt and assembled task) and session bookkeeping: no summary for users
QUIET_TYPES = {"task.prompt", "session.start", "session.ready", "session.attach", "session.detach", "session.memories",
               "agent.hello", "agent.ready"}


def user_list_item(item):
    return {k: v for k, v in item.items() if k not in LIST_HIDDEN}


def user_event(event):
    out = {k: event.get(k) for k in EVENT_KEYS if k in event}
    if event.get("type") in QUIET_TYPES:
        out["summary"] = None
    return out


def user_detail(call):
    out = {k: v for k, v in call.items() if k not in DETAIL_HIDDEN}
    out["events"] = [user_event(e) for e in call.get("events") or []]
    coverage = {}
    for key, value in (call.get("coverage") or {}).items():
        coverage[key] = {k: v for k, v in (value or {}).items() if k in ("state", "reason", "truncated")}
    out["coverage"] = coverage
    return out


def account(api, request):
    user, credential = api.principal(request, allow_keys=False)
    if user.get("status") != "active":
        raise AuthError("account_inactive", 403)
    return user


async def route(api, request, response):
    if request.method != "GET":
        raise AuthError("method_not_allowed", 405)
    api.limit("calls", request.ip)
    user = account(api, request)
    index = api.calls_index()
    if not index.enabled:
        raise AuthError("calls_unavailable", 404)
    if request.path == PATH:
        return response(200, await calls(api, request, user, index))
    record_id = request.path[len(PATH) + 1:]
    return response(200, {"ok": True, "call": await one(api, user, index, record_id)})


async def calls(api, request, user, index):
    from call_analysis import FLAGS

    def number(name):
        raw = request.query_one(name)
        if not raw:
            return None
        try:
            return float(raw)
        except ValueError:
            raise AuthError("invalid_filter", 400)

    since, until = number("since"), number("until")
    try:
        limit = min(100, max(1, int(request.query_one("limit") or 30)))
    except ValueError:
        raise AuthError("invalid_paging", 400)
    mode, flag = request.query_one("mode") or None, request.query_one("flag") or None
    if mode not in (None, "qa", "delegation") or (flag is not None and flag != "any" and flag not in FLAGS):
        raise AuthError("invalid_filter", 400)
    cursor = request.query_one("cursor")[:64] or None
    result = await asyncio.to_thread(index.list, since, until, {user["id"]}, mode, None, flag, None, limit, cursor)
    return {"ok": True, "items": [user_list_item(item) for item in result["items"]],
            "next_cursor": result["next_cursor"], "total": result["total"],
            "archive_error": result["archive_error"], "flag_labels": FLAGS}


async def one(api, user, index, record_id):
    from call_analysis import FLAGS, RECORD_ID_RE
    if not RECORD_ID_RE.match(record_id or ""):
        raise AuthError("not_found", 404)
    peek = await asyncio.to_thread(index.peek, record_id)
    if peek is None:
        call = await asyncio.to_thread(index.archived_one, record_id)
        if call is None or call.get("user_id") != user["id"]:
            raise AuthError("not_found", 404)
        call.update(events=[], turns=[], delegations=[], notes=[], flag_labels=FLAGS,
                    coverage={k: {"state": "purged"} for k in ("gateway", "model", "trace", "dsh")})
        return user_detail(call)
    if peek["user_id"] != user["id"]:
        raise AuthError("not_found", 404)
    dsh, dsh_state = await api.call_dsh(peek, record_id)
    call = await asyncio.to_thread(index.detail, record_id, dsh, dsh_state)
    if call is None or call.get("user_id") != user["id"]:
        raise AuthError("not_found", 404)
    return user_detail(call)
