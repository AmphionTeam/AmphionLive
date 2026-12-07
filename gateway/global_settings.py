"""管理 → 全局设置: gateway parameters a super admin changes from the web page, without editing service.env.

  GET  /admin/settings          -> {ok, version, can_edit, categories, items:[Item]}        (any admin; audited)
  PUT  /admin/settings          {version, changes:{key: value | null}} -> same body + changed   (super admin only)
                                 null = back to the default; 409 version_conflict when someone saved in between
  GET  /admin/settings/history?offset&limit -> {ok, total, offset, limit, entries:[audit row]}  (settings.* rows)

Three kinds of parameter (``effect``):
  runtime          read where it is used, so a save applies to the next call / request without a restart.
                   Calls already in progress keep the values they started with.
  gateway_restart  fixed when the gateway starts (routing, worker list, feature switches): shown read-only with its
                   running value. Not stored here on purpose: a value saved for "the next restart" would change the
                   service silently whenever someone restarts the gateway for another reason (SWITCHING.md).
  model_restart    model launch flags (checkpoint, capacity, GPU memory): read-only, as each instance reports them.

Effective value of a runtime parameter = the row a super admin saved (auth.db ``settings``), else the gateway's
environment (service.env), else the built-in default. With no rows every value is exactly what the gateway used
before this module existed. A row that no longer validates (a later release narrowed the range) is ignored and logged.
Every save is one transaction that bumps ``settings_version`` and writes one audit row per changed parameter
(settings.update / settings.reset with key, setting, old, new, version). Other processes (manage_users.py) bump the
same version; the gateway re-reads within DUPLEX_STORE_CHECK_SECONDS.
"""
import json
import math
import os
import re
import sqlite3

from auth_store import AuthError

RUNTIME, GATEWAY_RESTART, MODEL_RESTART = "runtime", "gateway_restart", "model_restart"
PATH = "/admin/settings"

CATEGORIES = [
    ("calls", "通话"),
    ("queue", "排队与分配"),
    ("accounts", "账号与登录"),
    ("limits", "访问频率限制"),
    ("agent", "服务端 Agent"),
    ("gateway", "网关启动配置"),
    ("model", "语音模型"),
    ("ui", "界面"),
]


def truthy_not_off(raw):
    """LIVECODE_SSO_AUTO_APPROVE's own rule (auth_http.py before this module): anything but 0/false/no is on."""
    return str(raw).strip().lower() not in ("0", "false", "no")


class Spec:
    """One runtime parameter: how the gateway reads it from the environment, and what the page may set it to."""

    def __init__(self, key, category, label, help_text, kind, default, env=None, parse=None, low=None, high=None,
                 unit="", zero=None, step=None, choices=None):
        self.key, self.category, self.label, self.help = key, category, label, help_text
        self.kind, self.default, self.env, self.unit = kind, default, env, unit
        self.low, self.high, self.zero, self.step = low, high, zero, step
        # kind "choice": choices() -> [(value, label)], read when needed (the list may come from a file that changes)
        self.choices = choices
        self.parse = parse or {"int": int, "float": float, "bool": truthy_not_off, "choice": str}[kind]

    def baseline(self, env):
        """What the gateway used before 全局设置: the environment variable (same conversion), else the default.

        A malformed environment value raises, exactly as the gateway's startup did before."""
        raw = env.get(self.env) if self.env else None
        if raw is None or (self.kind == "bool" and raw == ""):
            return self.default, "default"
        return self.parse(raw), "config"

    def validate(self, value):
        """A JSON value from the page -> the typed value, or ValueError(reason code)."""
        if self.kind == "choice":
            if not isinstance(value, str):
                raise ValueError("expected_string")
            if value not in {v for v, _ in self.choices()}:
                raise ValueError("unknown_choice")
            return value
        if self.kind == "bool":
            if not isinstance(value, bool):
                raise ValueError("expected_boolean")
            return value
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("expected_number")
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("expected_number")
        if self.kind == "int":
            if isinstance(value, float):
                if not value.is_integer():
                    raise ValueError("expected_integer")
                value = int(value)
        else:
            value = float(value)
        if value == 0 and self.zero:
            return value
        if (self.low is not None and value < self.low) or (self.high is not None and value > self.high):
            raise ValueError("out_of_range")
        return value

    def schema(self):
        out = {"key": self.key, "category": self.category, "label": self.label, "help": self.help,
               "type": self.kind, "unit": self.unit, "min": self.low, "max": self.high, "step": self.step,
               "zero_label": self.zero, "effect": RUNTIME, "editable": True}
        if self.kind == "choice":
            out["choices"] = [{"value": v, "label": label} for v, label in self.choices()]
        return out


# --- 界面模板: the web page's visual themes, registered in web/themes/manifest.json ---------------------------------
THEME_DEFAULT = "wave"
THEME_ID = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
THEME_FILE = re.compile(r"^themes/([a-z][a-z0-9-]{0,31})/(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}/){0,2}[A-Za-z0-9._-]{1,64}$")


def parse_theme_manifest(data):
    """web/themes/manifest.json -> ([{id, name, description, thumbnail, dark, files}], [problem]).

    An entry with a bad id, a duplicate id, no name, or a file outside its own themes/<id>/ folder is skipped (and
    named in the problems) instead of failing the whole list; the page applies the same rules (theme.js)."""
    problems, themes, seen = [], [], set()
    entries = data.get("themes") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        return [], ["themes_missing"]
    for index, entry in enumerate(entries):
        tid = entry.get("id") if isinstance(entry, dict) else None
        where = tid if isinstance(tid, str) and THEME_ID.match(tid) else f"#{index}"
        if not isinstance(tid, str) or not THEME_ID.match(tid):
            problems.append(f"{where}: bad_id")
            continue
        if tid in seen:
            problems.append(f"{where}: duplicate_id")
            continue
        name = entry.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > 20:
            problems.append(f"{where}: bad_name")
            continue
        files = entry.get("files")
        own = lambda path: isinstance(path, str) and (m := THEME_FILE.match(path)) is not None and m.group(1) == tid \
            and ".." not in path
        if not isinstance(files, list) or not all(own(f) for f in files) or f"themes/{tid}/theme.css" not in files:
            problems.append(f"{where}: bad_files")
            continue
        thumbnail = entry.get("thumbnail")
        if thumbnail is not None and not own(thumbnail):
            problems.append(f"{where}: bad_thumbnail")
            continue
        description = entry.get("description")
        seen.add(tid)
        themes.append({"id": tid, "name": name.strip(), "description": description if isinstance(description, str) else "",
                       "thumbnail": thumbnail, "dark": entry.get("dark") is True, "files": list(files)})
    return themes, problems


class ThemeCatalog:
    """The 界面模板 ids a super admin may pick, from the web page's manifest; re-read when the file changes.

    The gateway and the page are released separately, so the path is configurable (DUPLEX_UI_THEMES_MANIFEST, default
    web/themes/manifest.json beside this file). An unreadable list leaves only the built-in default 声波 selectable;
    the default is always selectable, even when a broken manifest leaves it out."""

    def __init__(self, path=None, log=None):
        here = os.path.dirname(os.path.abspath(__file__))
        self.path = path or os.environ.get("DUPLEX_UI_THEMES_MANIFEST") or os.path.join(here, "web", "themes", "manifest.json")
        self.log = log or (lambda *a, **k: None)
        self._stamp, self._themes, self._reported = None, None, None

    def themes(self):
        try:
            stat = os.stat(self.path)
            stamp = (stat.st_mtime_ns, stat.st_size)
            if stamp != self._stamp:
                with open(self.path, encoding="utf-8") as f:
                    themes, problems = parse_theme_manifest(json.load(f))
                self._stamp, self._themes = stamp, themes
                if problems:
                    self.log("ui_themes", result="skipped", problems=problems[:10])
                self._reported = None
        except (OSError, ValueError) as error:
            if self._reported != type(error).__name__:
                self.log("ui_themes", result="unavailable", error=type(error).__name__)
                self._reported = type(error).__name__
            self._stamp, self._themes = None, None
        themes = list(self._themes or [])
        if not any(t["id"] == THEME_DEFAULT for t in themes):
            themes.insert(0, {"id": THEME_DEFAULT, "name": "声波", "description": "", "thumbnail": None, "dark": False,
                              "files": [f"themes/{THEME_DEFAULT}/theme.css"]})
        return themes

    def choices(self):
        return [(t["id"], t["name"]) for t in self.themes()]


THEMES = ThemeCatalog()


def int_of_float(raw):
    return int(float(raw))


S = Spec
SPECS = [
    # --- 通话: each call reads these when it starts --------------------------------------------------------------
    S("idle_timeout", "calls", "无声断开", "客户端多久没有发来任何数据就结束通话。静音时客户端仍会持续发送，所以只有断网或页面关闭才会触发。",
      "float", 30.0, "DUPLEX_IDLE_TIMEOUT", low=5, high=600, unit="秒", zero="不断开", step=1),
    S("max_session_seconds", "calls", "单次通话最长时长", "到时自动结束通话。语音模型的上下文约 21 分钟，所以最多 1260 秒。",
      "float", 1200.0, "DUPLEX_MAX_SESSION_SECONDS", low=60, high=1260, unit="秒", step=1),
    S("lead_in_seconds", "calls", "开场静音", "通话就绪前先送给模型的静音时长，避免用户刚开口就停下时得不到回答。0 为不送。",
      "float", 0.0, "DUPLEX_LEAD_IN_SECONDS", low=0, high=3, unit="秒", step=0.1),
    S("opus_down_bitrate", "calls", "下行语音码率", "网关发给客户端的压缩语音码率。越高音质越好，流量越大。",
      "int", 32000, "DUPLEX_OPUS_DOWN_BITRATE", low=12000, high=128000, unit="bit/s", step=1000),
    S("opus_complexity", "calls", "下行编码复杂度", "压缩语音的编码复杂度，0 最省算力，10 音质最好。",
      "int", 5, "DUPLEX_OPUS_COMPLEXITY", low=0, high=10, step=1),
    # --- 排队与分配: read on every admission ----------------------------------------------------------------------
    S("queue_timeout", "queue", "排队最长等待", "所有语音实例都满时，新通话最多排队等多久；0 为不排队，直接提示繁忙。",
      "float", 0.0, "DUPLEX_QUEUE_TIMEOUT", low=5, high=600, unit="秒", zero="不排队", step=1),
    S("queue_max", "queue", "排队人数上限", "同时排队的通话数，超过时新通话直接提示繁忙。",
      "int", 16, "DUPLEX_QUEUE_MAX", low=1, high=200, unit="个", zero="不排队", step=1),
    S("lag_deprioritize_ms", "queue", "延迟高的实例靠后", "某个语音实例的输入延迟超过这个值时，新通话优先分给其他实例。",
      "float", 300.0, "DUPLEX_LAG_DEPRIORITIZE_MS", low=50, high=5000, unit="毫秒", step=10),
    S("upstream_retry_seconds", "queue", "接入重试时长", "语音实例刚释放上一通电话、暂时拒绝时，网关最多重试多久再提示繁忙。",
      "float", 5.0, "DUPLEX_UPSTREAM_RETRY_SECONDS", low=1, high=30, unit="秒", step=0.5),
    # --- 账号与登录 -----------------------------------------------------------------------------------------------
    S("default_max_sessions", "accounts", "新账号并发上限", "第一次用飞书登录时自动创建的账号，默认可以同时进行几通电话。邀请码的并发在创建邀请码时设置；已有账号不变，在「用户」里单独调整。",
      "int", 2, "DUPLEX_DEFAULT_MAX_SESSIONS", low=1, high=1000, unit="通", zero="不限", step=1),
    S("invite_redeem_enabled", "accounts", "允许用邀请码注册", "关闭后，登录页不再显示邀请码入口，新的兑换会被拒绝；已登录的账号不受影响。",
      "bool", True),
    S("feishu_login_enabled", "accounts", "允许飞书登录", "关闭后，登录页不再显示飞书登录；已登录的账号不受影响。服务器没有配置飞书登录时，打开也不会出现。",
      "bool", True),
    S("feishu_auto_approve", "accounts", "飞书新账号自动开通", "关闭后，第一次用飞书登录的人要等管理员在「用户」里审批。",
      "bool", True, "LIVECODE_SSO_AUTO_APPROVE"),
    # --- 访问频率限制: AuthApi.limit reads them per request --------------------------------------------------------
    S("rate_redeem", "limits", "兑换邀请码", "每个 IP 每分钟最多兑换次数。", "int", 10, "DUPLEX_RATE_REDEEM", low=1, high=1000, unit="次/分钟"),
    S("rate_refresh", "limits", "续期登录", "每个 IP 每分钟最多续期次数。", "int", 30, "DUPLEX_RATE_REFRESH", low=5, high=1000, unit="次/分钟"),
    S("rate_ticket", "limits", "发起通话", "每个账号每分钟最多申请的通话连接次数（网页、App 和密钥调用都算）。",
      "int", 60, "DUPLEX_RATE_TICKET", low=10, high=1000, unit="次/分钟"),
    S("rate_device", "limits", "设备授权申请", "每个 IP 每分钟最多申请的设备授权码。", "int", 10, "DUPLEX_RATE_DEVICE", low=1, high=1000, unit="次/分钟"),
    S("rate_poll", "limits", "设备授权轮询", "每个 IP 每分钟最多轮询次数。", "int", 30, "DUPLEX_RATE_POLL", low=5, high=1000, unit="次/分钟"),
    S("rate_sso", "limits", "发起飞书登录", "每个 IP 每分钟最多发起次数。", "int", 20, "DUPLEX_RATE_SSO", low=1, high=1000, unit="次/分钟"),
    S("rate_admin", "limits", "管理控制台请求", "每个 IP 每分钟最多的管理请求。不能低于 30，以免把自己挡在外面。",
      "int", 120, "DUPLEX_RATE_ADMIN", low=30, high=5000, unit="次/分钟"),
    S("rate_calls", "limits", "查看通话记录", "每个 IP 每分钟最多读取通话记录的次数。", "int", 120, "DUPLEX_RATE_CALLS", low=10, high=5000, unit="次/分钟"),
    S("rate_voiceprint", "limits", "声纹注册", "每个账号每分钟最多注册声纹次数。", "int", 10, "DUPLEX_RATE_VOICEPRINT", low=1, high=100, unit="次/分钟"),
    # --- 服务端 Agent ---------------------------------------------------------------------------------------------
    S("hosted_idle_after_call", "agent", "通话结束后回收工作区", "某人最后一通用服务端工作区的电话结束后，多久没有新请求就回收工作区（文件保留）；0 为按工作区自己的 30 分钟。",
      "int", 180, "DUPLEX_HOSTED_IDLE_AFTER_CALL", parse=int_of_float, low=30, high=3600, unit="秒", zero="按工作区默认", step=10),
    # --- 界面: what every visitor's web page looks like (管理控制台 → 界面模板 changes it; GET /auth/methods tells pages) --
    S("ui_theme", "ui", "默认界面模板", "所有人打开网页时看到的界面风格（含未登录的开始页）。在「界面模板」页预览和切换；"
      "每个人仍可用地址里的 ?theme= 在自己的标签页临时预览别的模板。",
      "choice", THEME_DEFAULT, choices=lambda: THEMES.choices()),
]
SPEC = {spec.key: spec for spec in SPECS}
RATE_KEYS = {f"rate_{b}" for b in ("redeem", "refresh", "ticket", "device", "poll", "sso", "admin", "calls", "voiceprint")}


class Settings:
    """The runtime parameters' effective values, cached in memory; refresh() re-reads auth.db when the version moved."""

    def __init__(self, store, env=None, log=None):
        self.store, self.log = store, log or (lambda *a, **k: None)
        if log:
            THEMES.log = log
        env = os.environ if env is None else env
        self.baseline = {}
        self.baseline_source = {}
        for spec in SPECS:
            self.baseline[spec.key], self.baseline_source[spec.key] = spec.baseline(env)
        self.overrides, self.meta, self.version, self.available = {}, {}, 0, False
        self.refresh(force=True)

    # --- reading -------------------------------------------------------------------------------------------------
    def get(self, key):
        return self.overrides.get(key, self.baseline[key])

    def source(self, key):
        return "page" if key in self.overrides else self.baseline_source[key]

    def ui_theme(self):
        """The default 界面模板 the pages get: the saved one while the manifest still lists it, else 声波 (logged once)."""
        value = self.get("ui_theme")
        if value in {v for v, _ in SPEC["ui_theme"].choices()}:
            self._theme_missing = None
            return value
        if getattr(self, "_theme_missing", None) != value:
            self.log("settings", result="fallback", key="ui_theme", value=str(value)[:32], reason="unknown_choice",
                     using=THEME_DEFAULT)
            self._theme_missing = value
        return THEME_DEFAULT

    def refresh(self, force=False):
        """Re-read auth.db if anything was saved since; a missing or broken table keeps the last good values."""
        try:
            version = self.store.settings_version()
            if not force and self.available and version == self.version:
                return False
            rows = self.store.settings_rows()
        except (sqlite3.Error, ValueError) as error:  # ValueError: a row that is not JSON
            if self.available or force:
                self.log("settings", result="unavailable", error=type(error).__name__)
            self.available = False
            return False
        overrides, meta = {}, {}
        for key, row in rows.items():
            spec = SPEC.get(key)
            if spec is None:
                self.log("settings", result="ignored", key=key[:64], reason="unknown")
                continue
            try:
                overrides[key] = spec.validate(row["value"])
            except ValueError as reason:
                self.log("settings", result="ignored", key=key, reason=str(reason))
                continue
            meta[key] = {"updated": row["updated"], "updated_by": row["updated_by"]}
        changed = overrides != self.overrides
        self.overrides, self.meta, self.version, self.available = overrides, meta, version, True
        self.apply()
        if changed and not force:
            self.log("settings", result="reloaded", version=version, overrides=sorted(overrides))
        return changed

    def apply(self):
        """Values other objects hold instead of asking (the store creates accounts and invites)."""
        if hasattr(self.store, "default_max_sessions"):
            self.store.default_max_sessions = self.get("default_max_sessions")

    # --- writing -------------------------------------------------------------------------------------------------
    def update(self, changes, expected_version, actor, ip=None, feishu_configured=False):
        """Validate everything first, then save atomically. Returns the number of parameters that changed."""
        if not isinstance(changes, dict) or not changes or len(changes) > len(SPECS):
            raise AuthError("no_changes", 400)
        if isinstance(expected_version, bool) or not isinstance(expected_version, int):
            raise AuthError("invalid_version", 400)
        self.refresh()
        if not self.available:
            raise AuthError("settings_unavailable", 503)
        if expected_version != self.version:
            raise AuthError("version_conflict", 409)
        planned, after = [], {key: self.get(key) for key in SPEC}
        for key, value in changes.items():
            spec = SPEC.get(key)
            if spec is None:
                raise SettingError("unknown_setting", key)
            if value is None:
                new, override = self.baseline[key], None
            else:
                try:
                    new = spec.validate(value)
                except ValueError as reason:
                    raise SettingError("invalid_setting", key, str(reason))
                # the default itself is a reset: the parameter goes on following service.env
                override = None if new == self.baseline[key] else new
            old = self.get(key)
            if override is None and key not in self.overrides:
                continue
            if override is not None and key in self.overrides and self.overrides[key] == override:
                continue
            after[key] = new
            planned.append((key, override, {"key": key, "setting": spec.label, "old": old, "new": new,
                                            "unit": spec.unit or None, "old_source": self.source(key),
                                            "new_source": "page" if override is not None else self.baseline_source[key]}))
        if not after["invite_redeem_enabled"] and not (after["feishu_login_enabled"] and feishu_configured):
            raise SettingError("login_method_required", "invite_redeem_enabled")
        if not planned:
            return 0
        self.store.save_settings(planned, expected_version, actor, ip)
        self.refresh(force=True)
        self.log("settings", result="saved", version=self.version, actor=actor, keys=[k for k, _, _ in planned])
        return len(planned)

    # --- the page ------------------------------------------------------------------------------------------------
    def items(self):
        out = []
        for spec in SPECS:
            item = spec.schema()
            meta = self.meta.get(spec.key) if spec.key in self.overrides else None
            value = self.ui_theme() if spec.key == "ui_theme" else self.get(spec.key)
            item.update(value=value, default=self.baseline[spec.key], source=self.source(spec.key),
                        updated=meta and meta["updated"], updated_by=meta and meta["updated_by"])
            out.append(item)
        return out


class SettingError(AuthError):
    """400 with the parameter it is about, so the page can mark the field."""

    def __init__(self, code, key, reason=None):
        super().__init__(code, 400)
        self.key, self.reason = key, reason


def fixed(key, category, label, value, help_text="", effect=GATEWAY_RESTART):
    return {"key": key, "category": category, "label": label, "help": help_text, "effect": effect,
            "editable": False, "value_text": value}


def on_off(flag):
    return "开" if flag else "关"


def seconds_text(value):
    value = float(value)
    return f"{value:g} 秒"


def readonly_items(gateway, sso):
    """What the running gateway was started with, and what each voice model instance reports. Never secrets."""
    items = []
    workers = list(getattr(gateway, "workers", None) or ())
    kinds = {"workspace": "普通与工作区通话", "service": "服务电话"}
    if workers:
        items.append(fixed("workers", "gateway", "语音实例与分配", "；".join(
            f"{w.name} · {w.capacity} 路 · {kinds.get(getattr(w, 'kind', 'workspace'), w.kind)}" for w in workers),
            "每个语音实例的接入容量，以及哪类通话分给它。改动要先在备用端口验证，再按发布流程切换。"))
        polled = any(getattr(w, "status_url", None) for w in workers)
        items.append(fixed("worker_status", "gateway", "读取实例上报的负载",
                           f"开 · 每 {getattr(gateway, 'status_interval', 2):g} 秒" if polled else "关"))
    if hasattr(gateway, "store_check"):
        items.append(fixed("store_check_seconds", "gateway", "账号停用后断开通话的检查间隔", seconds_text(gateway.store_check)))
    monitor = getattr(gateway, "monitor", None)
    if monitor is not None:
        items.append(fixed("monitor", "gateway", "对话监控（只在内存）", f"开 · 保留 {monitor.keep_seconds / 3600:g} 小时 · 最多 "
                           f"{monitor.max_sessions} 通" if monitor.enabled else "关"))
    calls = getattr(gateway, "calls", None)
    if calls is not None:
        items.append(fixed("recording", "gateway", "通话录音记录", on_off(getattr(calls, "enabled", False))))
    history = getattr(gateway, "history", None)
    if history is not None:
        items.append(fixed("metrics_history", "gateway", "趋势图历史（本机 SQLite）",
                           f"开 · 每 {history.interval:g} 秒采样 · 保留 {history.retention / 86400:g} 天"
                           if history.enabled else "关", "DUPLEX_METRICS_HISTORY / DUPLEX_METRICS_INTERVAL，重启网关生效。"))
    store = getattr(gateway, "store", None)
    if store is not None and hasattr(store, "legacy_enabled"):
        items.append(fixed("legacy_token", "gateway", "旧共享密钥", on_off(store.legacy_enabled and store.legacy_digest is not None),
                           "停用请用命令行 legacy disable，几秒内生效。"))
    items.append(fixed("feishu_configured", "gateway", "飞书登录（服务器配置）", "已配置" if sso and sso.enabled else "未配置"))
    if hasattr(gateway, "opus_enabled"):
        items.append(fixed("opus", "gateway", "压缩语音传输", "可用" if gateway.opus_enabled else "不可用"))
    if hasattr(gateway, "prompt_tests_enabled"):
        items.append(fixed("account_prompts", "gateway", "账号自定义提示词", on_off(gateway.prompt_tests_enabled)))
    tsasr = getattr(gateway, "tsasr", None)
    if tsasr is not None:
        items.append(fixed("voiceprint", "gateway", "声纹字幕", "已配置" if tsasr.enabled else "未配置"))
    try:
        import agent_bridge
        items.append(fixed("agent_confirm", "gateway", "电脑确认请求的等待时间", seconds_text(agent_bridge.CONFIRM_TIMEOUT)))
    except ImportError:
        pass
    age = getattr(gateway, "status_max_age", 6)
    for w in workers:
        fresh = w.reported_fresh(age) if hasattr(w, "reported_fresh") else False
        parts = [f"版本 {w.reported_model}" if fresh and getattr(w, "reported_model", None) else None,
                 f"容量 {w.reported_capacity} 路" if fresh and getattr(w, "reported_capacity", None) is not None else None,
                 {"standard": "标准语音", "paraling": "副语言语音"}.get(getattr(w, "reported_line", None) or "standard")]
        items.append(fixed(f"model:{w.name}", "model", f"语音实例 {w.name}",
                           " · ".join(p for p in parts if p) if fresh else "这个实例没有上报运行参数",
                           "版本、容量、显存上限、开场偏置和录音磁盘门限都是模型启动参数，需重启模型，按发布流程修改。",
                           MODEL_RESTART))
    return items


def view(api, admin):
    settings = api.gateway.settings
    settings.refresh()
    items = settings.items() if settings.available else []
    names = {}
    for item in items:
        uid = item.get("updated_by")
        if uid and uid not in names:
            user = api.store.get_user(uid)
            names[uid] = user["display_name"] if user else uid
        item["updated_by_name"] = names.get(uid) if uid else None
    return {"ok": True, "available": settings.available, "version": settings.version,
            "can_edit": api.store.is_super_admin(admin) and settings.available,
            "categories": [{"id": c, "label": label} for c, label in CATEGORIES],
            "items": items + readonly_items(api.gateway, api.sso)}


def route(api, request, admin, parts, response, page_args):
    """The /admin/settings endpoints; the caller already checked the admin, rate limit and Origin."""
    method = request.method
    if getattr(api.gateway, "settings", None) is None:
        raise AuthError("not_found", 404)
    if parts == ["settings"] and method == "GET":
        api.admin_audit_call(admin, request, "admin.settings.view")
        return response(200, view(api, admin))
    if parts == ["settings"] and method == "PUT":
        if not api.store.is_super_admin(admin):
            api.store.audit(admin["id"], "admin.denied", None, request.ip, path=PATH)
            raise AuthError("super_admin_required", 403)
        data = request.json()
        changed = api.gateway.settings.update(data.get("changes"), data.get("version"), admin["id"], request.ip,
                                              feishu_configured=bool(api.sso.enabled))
        return response(200, {**view(api, admin), "changed": changed})
    if parts == ["settings", "history"] and method == "GET":
        offset, limit = page_args(request, 20, 100)
        total, entries = api.store.audit_page(offset, limit, action="settings.")
        names = {}
        for entry in entries:
            if entry["actor"] not in names:
                user = api.store.get_user(entry["actor"])
                names[entry["actor"]] = user["display_name"] if user else None
            entry["actor_name"] = names[entry["actor"]]
            entry.pop("ip", None)
        api.admin_audit_call(admin, request, "admin.settings.history", offset=offset)
        return response(200, {"ok": True, "total": total, "offset": offset, "limit": limit, "entries": entries})
    raise AuthError("not_found", 404)
