"""Read the standalone scene catalog and the selected scene's assets from the checkout."""
import base64
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "harness/hosts/web"
WORKSPACES = ROOT / "demos/workspaces"
SCENARIOS = ROOT / "demos/service-calls/scenarios.json"
HINTS = {
    "fourhz": "What speech-to-text products does Four Hertz offer?",
    "robot-yard": "Where is the robot? Move one step to the right.",
    "voice-cloning": "Switch to the whisper voice. Now tell me a short story.",
}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


workspaces = {w["name"]: w for w in read_json(WORKSPACES / "workspaces.json") if w["name"] in HINTS}
stores = {s["id"]: s for s in read_json(SCENARIOS)["stores"] if s["kind"] == "order"}


def catalog():
    return {
        "workspaces": [{"id": name, "title": w.get("titles", {}).get("en", w["title"]), "hint": HINTS[name]}
                       for name, w in workspaces.items()],
        "stores": [{"id": s["id"], "name": s["name"], "lang": s["lang"]} for s in stores.values()],
    }


def page_file(page):
    route = page.get("text", page["page"]).split("#")[0].split("?")[0].lstrip("/")
    return route + "index.html" if not route or route.endswith("/") else route


def workspace_files(name):
    w = workspaces[name]
    folder = WORKSPACES / name
    if "pages" in w:
        return sorted({folder / page_file(p) for p in w["pages"]})
    return [folder / f for f in ("index.html", "style.css", "script.js", "tools.json")] + sorted(folder.glob("voices/*.mp3"))


def scene_data(name):
    if name in stores:
        return {"store": stores[name]}
    w = workspaces[name]
    folder = WORKSPACES / name
    files = {}
    for path in workspace_files(name):
        if path.suffix == ".mp3":
            files[path.relative_to(folder).as_posix()] = "data:audio/mpeg;base64," + base64.b64encode(path.read_bytes()).decode()
        else:
            files[path.relative_to(folder).as_posix()] = path.read_text()
    return {"workspace": w, "files": files}


# As the web page's serviceInstructions (harness/hosts/web/service-calls.js): delegate stays in a store call's tools,
# and nothing behind the call takes a hand-off.
NO_COMPUTER = {
    "en": "There is no computer on this call to hand work to: if the store's tools cannot do something, tell the caller "
          "briefly that it cannot be done on the phone instead of delegating.",
    "zh": "这通电话没有可以交办任务的电脑：店里的工具做不到的事，就简短告诉对方电话里办不了，不要委派。",
}


def session_config(name):
    if name in stores:
        store = stores[name]
        line = NO_COMPUTER["zh" if store["lang"] == "zh" else "en"]
        return f'{store["instructions"].rstrip()}\n\n{line}', store["tools"]
    w = workspaces[name]
    instructions = " ".join(w["voice"])
    if "pages" in w:
        # Keep one copy of the route list in the small models' context.
        routes = ", ".join(p["page"] for p in w["pages"])
        instructions += f" Answer from the saved pages. Available pages: {routes}."
        page_args = {"type": "object", "required": ["page"], "properties": {
            "page": {"type": "string", "description": "Exact route from the list of available pages."},
            "lang": {"type": "string", "enum": ["en", "zh"]}}}
        tools = [
            {"name": "show_page", "description": "Show a page in the notebook.", "parameters": page_args},
            {"name": "read_page", "description": "Open a page and return its text to answer the caller.", "parameters": page_args},
            {"name": "search_site", "description": "Find passages about a topic and open the best match.",
             "parameters": {"type": "object", "required": ["query"], "properties": {"query": {"type": "string"}}}},
        ]
    else:
        tools = read_json(WORKSPACES / name / "tools.json")
    if name == "voice-cloning":
        tools.append({"name": "change_setting", "description": "Return to your original voice.",
                      "parameters": {"type": "object", "required": ["name", "value"], "properties": {
                          "name": {"type": "string", "enum": ["voice"]}, "value": {"type": "string", "enum": ["default"]}}}})
    return instructions, tools
