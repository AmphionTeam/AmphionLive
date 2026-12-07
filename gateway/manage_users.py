#!/usr/bin/env python3
"""Admin CLI for the LiveCode duplex gateway account store (run on the server).

  manage_users.py init
  manage_users.py user add alice --name "Alice" [--role admin] [--max-sessions 2] [--daily-minutes 0]
  manage_users.py user list | disable ID | enable ID | approve ID | set-limit ID --max-sessions N [--daily-minutes M]
  manage_users.py user logout ID                       # log out everywhere (refresh + access tokens, live sessions)
  manage_users.py user set-role ID user|admin [--force]
  manage_users.py user super-admin ID on|off           # 管理 → 全局设置: only super admins (admins) may change it
  manage_users.py settings list                        # what was changed on the 全局设置 page (rest: service.env)
  manage_users.py settings reset KEY [KEY ...] | --all # back to service.env / built-in default, audited
  manage_users.py key create alice --name laptop [--expires-days 90] (--token-out FILE | --print-token)
  manage_users.py key list [ID] | revoke KEY_ID
  manage_users.py invite create --label "trial" [--expires-hours 72] [--max-uses 1] [--max-sessions 1]
                                [--daily-minutes 60] (--code-out FILE | --print-code)
  manage_users.py invite list | revoke INVITE_ID
  manage_users.py legacy disable | enable | set-limit N   # the old shared token, user "legacy"
  manage_users.py admin-token --token-out FILE [--overwrite]
  manage_users.py audit [--limit 50]
  manage_users.py history import [--recordings DIR] [--days 7]   # gateway.json -> each user's 历史对话 (once per call)

Paths: --db (default $DUPLEX_AUTH_DB or /data2/livecode-duplex/config/auth.db) and --signing-key
(default $DUPLEX_AUTH_SIGNING_KEY or auth-signing-key next to the database). Secrets are written only to a
new 0600 file or, on explicit request, stdout; never to logs. The gateway sees changes within seconds.
"""
import argparse
import datetime
import json
import os
from pathlib import Path
import secrets
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from auth_store import INVITE_DEFAULT_HOURS, INVITE_MAX_HOURS, LEGACY_ID, AuthError, AuthStore  # noqa: E402
import global_settings  # noqa: E402

DEFAULT_DB = "/data2/livecode-duplex/config/auth.db"


def invite_hours(value):
    hours = float(value)
    if not 0 < hours <= INVITE_MAX_HOURS:
        raise argparse.ArgumentTypeError(f"invite expiry must be greater than 0 and at most {INVITE_MAX_HOURS} hours")
    return hours


def write_secret(path, value, overwrite=False):
    path = Path(path)
    if overwrite:
        tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(value + "\n")
        os.replace(tmp, path)
    else:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(value + "\n")


def deliver(value, out, show, what):
    if out:
        write_secret(out, value)
        print(f"{what} written to {out} (mode 0600)")
    elif show:
        print(value)


def when(ts):
    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else "-"


def table(rows, columns):
    print("  ".join(f"{c:<{w}}" for c, w in columns))
    for row in rows:
        print("  ".join(f"{str(row.get(c, '')):<{w}}" for c, w in columns))


def secret_target(parser, out_flag, show_flag):
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument(out_flag, dest="out", help="new file to receive the secret (created 0600)")
    group.add_argument(show_flag, dest="show", action="store_true", help="print the secret on stdout")


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", default=os.environ.get("DUPLEX_AUTH_DB", DEFAULT_DB))
    parser.add_argument("--signing-key", default=os.environ.get("DUPLEX_AUTH_SIGNING_KEY"))
    sub = parser.add_subparsers(dest="area", required=True)
    sub.add_parser("init")

    user = sub.add_parser("user").add_subparsers(dest="action", required=True)
    add = user.add_parser("add")
    add.add_argument("id")
    add.add_argument("--name")
    add.add_argument("--role", choices=("user", "admin"), default="user")
    add.add_argument("--max-sessions", type=int, default=2)
    add.add_argument("--daily-minutes", type=int, default=0)
    user.add_parser("list")
    for name in ("disable", "enable", "approve", "logout"):
        user.add_parser(name).add_argument("id")
    role = user.add_parser("set-role")
    role.add_argument("id")
    role.add_argument("role", choices=("user", "admin"))
    role.add_argument("--force", action="store_true", help="allow removing the last active admin")
    sup = user.add_parser("super-admin", help="grant or revoke 全局设置 editing (the account must be an admin)")
    sup.add_argument("id")
    sup.add_argument("state", choices=("on", "off"))
    limit = user.add_parser("set-limit")
    limit.add_argument("id")
    limit.add_argument("--max-sessions", type=int)
    limit.add_argument("--daily-minutes", type=int)

    key = sub.add_parser("key").add_subparsers(dest="action", required=True)
    create = key.add_parser("create")
    create.add_argument("user")
    create.add_argument("--name", default="cli")
    create.add_argument("--expires-days", type=int, default=90)
    secret_target(create, "--token-out", "--print-token")
    key.add_parser("list").add_argument("user", nargs="?")
    key.add_parser("revoke").add_argument("key_id")

    invite = sub.add_parser("invite").add_subparsers(dest="action", required=True)
    make = invite.add_parser("create")
    make.add_argument("--label", required=True)
    make.add_argument("--expires-hours", type=invite_hours, default=INVITE_DEFAULT_HOURS)
    make.add_argument("--max-uses", type=int, default=1)
    make.add_argument("--max-sessions", type=int, default=1)
    make.add_argument("--daily-minutes", type=int, default=0)
    secret_target(make, "--code-out", "--print-code")
    invite.add_parser("list")
    invite.add_parser("revoke").add_argument("invite_id")

    legacy = sub.add_parser("legacy").add_subparsers(dest="action", required=True)
    legacy.add_parser("disable")
    legacy.add_parser("enable")
    legacy.add_parser("set-limit").add_argument("max_sessions", type=int)

    settings = sub.add_parser("settings").add_subparsers(dest="action", required=True)
    settings.add_parser("list")
    reset = settings.add_parser("reset")
    reset.add_argument("keys", nargs="*")
    reset.add_argument("--all", action="store_true")

    admin = sub.add_parser("admin-token")
    admin.add_argument("--token-out", required=True)
    admin.add_argument("--overwrite", action="store_true")
    sub.add_parser("audit").add_argument("--limit", type=int, default=50)
    history = sub.add_parser("history").add_subparsers(dest="action", required=True)
    imported = history.add_parser("import")
    imported.add_argument("--recordings", default=os.environ.get("DUPLEX_RECORD_DIR",
                                                                  "/data2/livecode-duplex/recordings"))
    imported.add_argument("--days", type=float, default=7)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    os.umask(0o077)
    if args.area == "admin-token":
        if Path(args.token_out).exists() and not args.overwrite:
            raise SystemExit(f"{args.token_out} exists; pass --overwrite to rotate")
        write_secret(args.token_out, "lca_" + secrets.token_urlsafe(32), overwrite=args.overwrite)
        print(f"admin token written to {args.token_out} (mode 0600)")
        return
    signing = args.signing_key or str(Path(args.db).with_name("auth-signing-key"))
    store = AuthStore(args.db, signing)
    actor = f"cli:{os.environ.get('SUDO_USER') or os.environ.get('USER') or 'admin'}"
    try:
        run(store, args, actor)
    except (KeyError, ValueError) as error:
        raise SystemExit(f"error: {error}")


def guard_last_admin(store, user_id, force):
    user = store.get_user(user_id)
    if user is None:
        raise KeyError(user_id)
    others = [a for a in store.active_admins() if a != user_id]
    if user["role"] == "admin" and user["status"] == "active" and not others and not force:
        raise SystemExit(f"{user_id} is the last active admin; pass --force to remove anyway")


def run(store, args, actor):
    if args.area == "init":
        print(f"store ready: {store.db_path}")
    elif args.area == "user":
        if args.action == "add":
            store.create_user(args.id, args.name or args.id, role=args.role, max_sessions=args.max_sessions,
                              daily_seconds=args.daily_minutes * 60, actor=actor)
            print(f"user {args.id} created")
        elif args.action == "list":
            rows = [dict(u, created=when(u["created"]), daily_min=u["daily_seconds"] // 60,
                         today_min=round(store.used_seconds(u["id"]) / 60, 1)) for u in store.list_users()]
            for row in rows:
                row["role"] = "super" if store.is_super_admin(row) else row["role"]
            table(rows, [("id", 16), ("source", 7), ("status", 8), ("role", 5), ("max_sessions", 12),
                         ("daily_min", 9), ("today_min", 9), ("created", 16), ("display_name", 0)])
        elif args.action in ("disable", "enable", "approve"):
            if args.action == "disable":
                guard_last_admin(store, args.id, False)
            store.update_user(args.id, actor=actor, status="disabled" if args.action == "disable" else "active")
            print(f"user {args.id}: {args.action}d")
        elif args.action == "logout":
            print(f"{args.id}: logged out everywhere ({store.logout_everywhere(args.id, actor)} refresh tokens revoked)")
        elif args.action == "set-role":
            if args.role == "user":
                guard_last_admin(store, args.id, args.force)
            store.update_user(args.id, actor=actor, role=args.role)
            print(f"user {args.id}: role {args.role}")
        elif args.action == "super-admin":
            store.set_super_admin(args.id, args.state == "on", actor=actor)
            print(f"user {args.id}: super admin {args.state}")
        elif args.action == "set-limit":
            fields = {}
            if args.max_sessions is not None:
                fields["max_sessions"] = args.max_sessions
            if args.daily_minutes is not None:
                fields["daily_seconds"] = args.daily_minutes * 60
            store.update_user(args.id, actor=actor, **fields)
            print(f"user {args.id}: limits updated")
    elif args.area == "key":
        if args.action == "create":
            key_id, key = store.create_key(args.user, args.name, args.expires_days, actor=actor)
            deliver(key, args.out, args.show, f"key {key_id} for {args.user}")
        elif args.action == "list":
            rows = [dict(k, created=when(k["created"]), expires=when(k["expires"]), revoked=when(k["revoked"]),
                         last_used=when(k["last_used"])) for k in store.list_keys(args.user)]
            table(rows, [("id", 16), ("user_id", 16), ("name", 12), ("created", 16), ("expires", 16),
                         ("revoked", 16), ("last_used", 16)])
        elif args.action == "revoke":
            if not store.revoke_key(args.key_id, actor=actor):
                raise SystemExit("no such active key")
            print(f"key {args.key_id} revoked")
    elif args.area == "invite":
        if args.action == "create":
            invite_id, code = store.create_invite(args.label, args.expires_hours, args.max_uses, args.max_sessions,
                                                  args.daily_minutes * 60, actor=actor)
            deliver(code, args.out, args.show, f"invite {invite_id}")
        elif args.action == "list":
            rows = [dict(i, created=when(i["created"]), expires=when(i["expires"]), revoked=when(i["revoked"]))
                    for i in store.list_invites()]
            table(rows, [("id", 16), ("label", 16), ("uses", 4), ("max_uses", 8), ("max_sessions", 12),
                         ("expires", 16), ("revoked", 16)])
        elif args.action == "revoke":
            if not store.revoke_invite(args.invite_id, actor):
                raise SystemExit("no such active invite")
            print(f"invite {args.invite_id} revoked")
    elif args.area == "legacy":
        if store.get_user(LEGACY_ID) is None:
            store.create_user(LEGACY_ID, "Legacy shared token", source="legacy", max_sessions=0, actor=actor)
        if args.action == "set-limit":
            store.update_user(LEGACY_ID, actor=actor, max_sessions=args.max_sessions)
        else:
            store.update_user(LEGACY_ID, actor=actor, status="disabled" if args.action == "disable" else "active")
        print(f"legacy: {args.action} ok")
    elif args.area == "settings":
        rows = store.settings_rows()
        if args.action == "list":
            print(f"version {store.settings_version()}; parameters not listed follow service.env or the built-in default")
            table([{"key": k, "value": json.dumps(r["value"]), "updated": when(r["updated"]), "by": r["updated_by"]}
                   for k, r in sorted(rows.items())], [("key", 24), ("value", 10), ("updated", 16), ("by", 0)])
            return
        keys = sorted(rows) if args.all else args.keys
        if not keys:
            raise SystemExit("name the parameters to reset, or pass --all")
        missing = [k for k in keys if k not in rows]
        if missing:
            raise SystemExit(f"not changed on the page: {', '.join(missing)}")
        spec = global_settings.SPEC
        changes = [(k, None, {"key": k, "setting": spec[k].label if k in spec else k, "old": rows[k]["value"],
                              "new": None, "new_source": "config"}) for k in keys]
        try:
            version = store.save_settings(changes, store.settings_version(), actor)
        except AuthError:
            raise SystemExit("someone saved 全局设置 at the same moment; run again")
        print(f"reset {', '.join(keys)} (version {version}); the gateway applies it within a few seconds")
    elif args.area == "history":
        since = time.time() - args.days * 86400
        added = skipped = 0
        for path in sorted(Path(args.recordings).glob("*/gateway.json")):
            try:
                doc = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                skipped += 1
                continue
            if not isinstance(doc, dict) or (doc.get("started_at") or 0) < since:
                continue
            if store.add_conversation(doc.get("record_id") or path.parent.name, doc.get("user_id"), doc.get("mode"),
                                      doc.get("client"), doc["started_at"], doc.get("duration_s") or 0,
                                      doc.get("transcript")):
                added += 1
        print(f"history import: {added} added, {skipped} unreadable (already imported, empty or shared-token calls skip)")
    elif args.area == "audit":
        rows = store.db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (args.limit,)).fetchall()
        for row in reversed(rows):
            print(json.dumps({"ts": when(row["ts"]), "actor": row["actor"], "action": row["action"],
                              "user": row["user_id"], "ip": row["ip"],
                              "detail": json.loads(row["detail"]) if row["detail"] else None}, ensure_ascii=False))


if __name__ == "__main__":
    main()
