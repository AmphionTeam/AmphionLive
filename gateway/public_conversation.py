"""One owner for a public visitor's completed conversational/settings turn.

Use the actual current-turn reply, not a list of language names or exact questions.
A capability/setting request already confirmed by the voice does not become an
agent task. Work requests, compound requests and unfinished acknowledgements pass.
"""
import re

_CONFIRMATION = re.compile(
    r"^(?:yes\b|sure\b|certainly\b|of course\b|i (?:can|will|have|am now)\b|i['’]ll\b|"
    r"(?:switched|changed|enabled|disabled|opened|set|done|now)\b)"
    r"|\b(?:is|are) now (?:open|on|off|enabled|disabled|selected)\b"
    r"|^(?:可以|当然|没问题|好的|好[，,。 ]|已经|已|现在|从现在起|切换|换成|改成|打开|关闭|开启|我会|我能)", re.I)
# Actual work must still run, including a compound request after a setting change.
_WORK = re.compile(
    r"\b(?:build|make|create|implement|write|rewrite|code|coding|fix|debug|edit|modify|develop|generate|translate|summarize|calculate|compute|search|research|fetch|retrieve|read|run|execute|install|deploy|delete|remove|weather|news|price|document|file|repository|commit)\b"
    r"|(?:编写|写个|写一|写代码|搭建|创建|开发|制作|修改|修复|调试|删除|安装|部署|运行|执行|翻译|总结|计算|搜索|检索|查询|读取|文件|代码|天气|新闻|价格)", re.I)

_PENDING = re.compile(r"\b(?:let me|i can help|i can assist|one moment|please wait|about to|going to (?:switch|change|open)|i['’]ll (?:switch|change|open)|i will (?:switch|change|open))\b|(?:我来|帮你|帮助|马上|稍等|准备|正在|这就|将要)", re.I)
_BARE_ACK = re.compile(r"(?:yes|sure|certainly|of course|okay|ok|可以|好的|好|没问题)[，,。.!！ ]*", re.I)


def _current_spoken_reply(session):
    monitor = getattr(session, "monitor", None)
    if monitor is None:
        return ""
    spoken = "".join(getattr(monitor, "reply", []) or [])
    for entry, _ in reversed(getattr(monitor, "entries", []) or []):
        if entry.get("role") == "user":
            break
        if entry.get("role") == "assistant":
            spoken = entry.get("text", "") + " " + spoken
    return spoken.strip()


def skip_public_completed_turn_delegate(session, frame):
    if not str(getattr(session, "user", "")).startswith("public-") or frame.get("name") != "delegate":
        return False
    args = frame.get("arguments")
    if not isinstance(args, dict) or args.get("kind") == "cancel":
        return False
    text = args.get("text", args.get("task", ""))
    if not isinstance(text, str) or not 0 < len(text) <= 180:
        return False
    text = re.sub(r"\s+", " ", text.strip())
    spoken = _current_spoken_reply(session)
    return bool(spoken and len(spoken) <= 180 and _CONFIRMATION.search(spoken)
                and not _WORK.search(text) and not _WORK.search(spoken)
                and not _PENDING.search(spoken) and not _BARE_ACK.fullmatch(spoken))
