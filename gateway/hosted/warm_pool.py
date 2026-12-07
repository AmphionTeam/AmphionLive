"""Single-use, unbound DSH containers. Workspace moves are journaled before credentials are delivered."""
import json
import os
from pathlib import Path
import secrets
import shutil
import time


# Per-user directories moved into a claimed slot (same filesystem, inode preserved).
# "workspace" is user-visible; "sessions" is the private DSH conversation store
# (never exported) and has no standby placeholder, so an unbound DSH cannot write it.
BOUND = ("workspace", "sessions")


class PoolError(Exception):
    def __init__(self, code="hosted_unavailable", status=503):
        self.code, self.status = code, status


def atomic_json(path, value, uid=None):
    temporary = path.with_suffix(".next")
    temporary.write_text(json.dumps(value))
    if uid is not None:
        os.chown(temporary, uid, uid)
    temporary.chmod(0o400 if uid is not None else 0o600)
    temporary.replace(path)


class WarmPool:
    def __init__(self, supervisor):
        self.owner = supervisor
        self.root = supervisor.root / ".pool"
        self.root.mkdir(mode=0o700, exist_ok=True)
        self.slots = {}
        self.counts = {"created": 0, "claimed": 0, "fallback": 0, "failed": 0}

    @property
    def size(self):
        return max(0, min(4, int(self.owner.config.get("pool_size", 0))))

    def directory(self, value):
        path = Path(value)
        if path.parent != self.root or len(path.name) != 32 or any(c not in "0123456789abcdef" for c in path.name):
            raise PoolError()
        if path.is_symlink():
            raise PoolError()
        return path

    def ready(self, slot):
        try:
            return (Path(slot["directory"]) / "status" / "ready").read_text() == slot["id"]
        except OSError:
            return False

    def discard(self, slot):
        self.remove(slot["container"])
        directory = self.directory(slot["directory"])
        # An unexpected file is quarantined, never silently removed as an empty standby.
        workspace = directory / "workspace"
        if workspace.exists() and any(workspace.iterdir()):
            raise PoolError()
        sessions = directory / "sessions"
        if sessions.is_symlink() or (sessions.exists() and any(sessions.iterdir())):
            raise PoolError()
        shutil.rmtree(directory, ignore_errors=True)
        self.slots.pop(slot["id"], None)

    def remove(self, container):
        result = self.owner.docker("rm", "-f", container, check=False)
        if result.returncode and "no such container:" not in result.stderr.lower():
            raise PoolError()

    def fill_once(self):
        # Pool operations share the supervisor lock with claims and capacity checks.
        with self.owner.lock:
            for slot in list(self.slots.values()):
                age = time.time() - slot["created"]
                if not self.owner.alive(slot) or age > (3600 if self.ready(slot) else 45):
                    self.discard(slot)
            for _ in range(max(0, self.size - len(self.slots))):
                identifier = secrets.token_hex(16)
                directory = self.root / identifier
                directory.mkdir(mode=0o755)
                directory.chmod(0o755)
                (directory / "workspace").mkdir(mode=0o700)
                (directory / "status").mkdir(mode=0o700)
                os.chown(directory / "workspace", 1000, 1000)
                os.chown(directory / "status", 1000, 1000)
                slot = {"id": identifier, "directory": str(directory), "created": time.time(),
                        "container": "livecode-prewarm-" + identifier[:24], "model_token": secrets.token_urlsafe(32)}
                bootstrap = {"pool": identifier, "model": self.owner.config["model"],
                             "model_url": self.owner.model_url, "model_token": slot["model_token"],
                             **self.owner.session_settings}
                atomic_json(directory / "bootstrap.json", bootstrap, 1000)
                self.slots[identifier] = slot
                try:
                    self.owner.launch(slot["container"], [f"type=bind,src={directory},dst=/run/livecode"],
                                      self.owner.config.get("pool_image"))
                    self.counts["created"] += 1
                except Exception:
                    self.counts["failed"] += 1
                    self.discard(slot)
                    raise

    def maintain(self):
        while True:
            try:
                self.fill_once()
            except Exception:
                print(json.dumps({"event": "hosted_pool_fill_failed"}), flush=True)
                time.sleep(8)
            time.sleep(2)

    def take(self):
        for slot in list(self.slots.values()):
            if not self.ready(slot):
                continue
            if not self.owner.alive(slot):
                self.discard(slot)
                continue
            del self.slots[slot["id"]]
            return slot
        if self.size:
            self.counts["fallback"] += 1
        return None

    def claim(self, state, worker, slot):
        directory = self.directory(slot["directory"])
        state.update(pool_directory=str(directory), pool_container=slot["container"], phase="claiming",
                     model_token=slot["model_token"], startup="pool")
        worker["model_token"] = slot["model_token"]
        self.owner.states[state["user_id"]] = state
        self.owner.save(state)
        try:
            # Both paths are on the same filesystem: preserve the directory inode and every user file.
            # The DSH session store moves in before the binding, so the bridge resumes it after binding.
            for name in BOUND:
                user, bound = Path(state["directory"]) / name, directory / name
                if not user.is_dir() or user.is_symlink():
                    if name == "workspace":
                        raise PoolError()
                    continue
                if bound.exists():
                    bound.rmdir()
                user.rename(bound)
                user.symlink_to(bound, target_is_directory=True)
            self.owner.docker("rename", slot["container"], state["container"])
            atomic_json(Path(state["directory"]) / "worker.json", worker, 1000)
            # Publishing the binding is the final step; no user session exists before this atomic rename.
            atomic_json(directory / "binding.json", {**worker, "pool": slot["id"]}, 1000)
            state["phase"] = "running"
            self.owner.save(state)
            self.counts["claimed"] += 1
            print(json.dumps({"event": "hosted_pool_claim", "agent_id": state["agent_id"]}), flush=True)
        except Exception:
            self.owner.stop(state["user_id"])
            self.counts["failed"] += 1
            raise PoolError()

    def workspace(self, state, name="workspace"):
        if state.get("pool_directory"):
            return self.directory(state["pool_directory"]) / name
        return Path(state["directory"]) / name

    def sessions(self, state):
        return self.workspace(state, "sessions")

    def release(self, state):
        if not state.get("pool_directory"):
            return
        directory = self.directory(state["pool_directory"])
        self.remove(state["pool_container"])
        for name in BOUND:
            user, bound = Path(state["directory"]) / name, directory / name
            if user.is_symlink():
                if user.readlink() != bound:
                    raise PoolError()
                user.unlink()
            if bound.exists() and not bound.is_symlink():
                if user.exists():
                    # A claim interrupted before moving the original directory has only an empty standby.
                    bound.rmdir()
                else:
                    bound.rename(user)
            if name == "workspace" and not user.is_dir():
                raise PoolError()
        if directory.exists():
            shutil.rmtree(directory)
        for key in ("pool_directory", "pool_container", "phase"):
            state.pop(key, None)

    def recover(self):
        with self.owner.lock:
            for state in list(self.owner.states.values()):
                if state.get("pool_directory") and (state.get("phase") != "running" or not self.owner.alive(state)):
                    self.owner.stop(state["user_id"])
            assigned = {state.get("pool_directory") for state in self.owner.states.values()}
            for directory in self.root.iterdir():
                if str(directory) not in assigned:
                    self.directory(str(directory))
                    self.discard({"id": directory.name, "directory": str(directory),
                                  "container": "livecode-prewarm-" + directory.name[:24]})

    def status(self):
        with self.owner.lock:
            ready = sum(self.ready(slot) for slot in self.slots.values())
            return {"target": self.size, "ready": ready, "starting": len(self.slots) - ready,
                    "assigned": sum(bool(state.get("pool_directory")) for state in self.owner.states.values()),
                    "max_instances": self.owner.config.get("max_instances", 4), **self.counts}
