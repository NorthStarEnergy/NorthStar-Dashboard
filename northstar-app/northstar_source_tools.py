"""Repository tools for the authenticated dashboard workspace owner."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import threading
import time

from northstar_ai_tools import function, TEXT

CODE_QUESTION = re.compile(r"\b(codebase|code base|(?:my|our|your|dashboard|NorthStar) code|source (?:code|files?)|repository|repo|docstrings?|frontend|backend)\b|\b[\w-]+\.(?:js|css|py|[cm]js|tsx?|html|ps1|md)\b", re.I)
EXTENSIONS = {".py", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".css", ".html", ".ps1", ".md"}
_pending = {}
_lock = threading.Lock()


def workspace():
    return Path(os.environ.get("NORTHSTAR_DEVELOPMENT_ROOT") or Path.home() / "Documents/GitHub/NorthStar Dashboard").resolve()


class SourceSession:
    MAX_CALLS = 10

    def __init__(self, actor, edits=False):
        self.root = workspace()
        self.actor = actor
        self.edits = edits
        self.calls = 0
        self.trace, self.evidence, self.citations, self.proposals = [], [], [], []
        self.read_ranges = {}
        try:
            output = subprocess.check_output(["git", "-C", str(self.root), "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "northstar-app", "northstar-games", "northstar-manager"], timeout=8)
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError("Dashboard checkout unavailable") from exc
        excluded = {"data", "outputs", "config", "tmp", "vendor", "node_modules", "dist", "handoff"}
        self.files = sorted({name for name in output.decode("utf-8").split("\0") if name and Path(name).suffix.lower() in EXTENSIONS
                             and not any(part.startswith(".") or part.lower() in excluded for part in Path(name).parts)})

    def tools(self):
        tools = [function("find_source_files", "List matching checkout paths by filename fragment. Use an empty fragment to browse.", {"fragment": TEXT}),
                 function("search_source", "Find a literal phrase or function definition in source contents. Returns paths and line numbers.", {"text": TEXT}),
                 function("read_source", "Read a source file at a one-based line number.", {"path": TEXT, "line": {"type": "integer"}})]
        if self.edits:
            tools.append(function("propose_edit", "Propose one exact replacement in a file you read. The user reviews and applies it.", {"path": TEXT, "before": TEXT, "after": TEXT}))
        return tools

    def file(self, name):
        if name not in self.files:
            raise ValueError("Choose a listed source file")
        path = self.root / name
        if path.resolve() != path or not path.is_file() or path.stat().st_size > 8_000_000:
            raise ValueError("File is unavailable or too large")
        return path

    def execute(self, name, arguments):
        self.calls += 1
        try:
            if self.calls > self.MAX_CALLS:
                raise ValueError("Tool budget reached")
            args = json.loads(arguments)
            if name == "find_source_files":
                matches = [f for f in self.files if args["fragment"].casefold() in f.casefold()]
                result = {"files": matches[:100], "total": len(matches)}
            elif name == "search_source":
                needle = args["text"].strip().casefold()
                if not 2 <= len(needle) <= 200:
                    raise ValueError("Supply a search term of 2 to 200 characters")
                hits = []
                for filename in self.files:
                    try:
                        lines = self.file(filename).read_text(encoding="utf-8-sig").splitlines()
                    except (OSError, ValueError):
                        continue
                    for number, line in enumerate(lines, 1):
                        if needle in line.casefold():
                            hits.append({"path": filename, "line": number, "text": line.strip()[:180]})
                            break
                    if len(hits) >= 40:
                        break
                result = {"matches": hits}
            elif name == "read_source":
                path = self.file(args["path"])
                lines = path.read_text(encoding="utf-8-sig").splitlines()
                start = max(1, int(args["line"]))
                excerpt = "\n".join(lines[start-1:start+59])[:12000]
                if not excerpt:
                    raise ValueError("No text at that line")
                self.read_ranges.setdefault(args["path"], []).append(excerpt)
                cite = f'{args["path"]}:L{start}'
                self.citations.append({"id": cite, "title": cite, "source_kind": "repository", "source": args["path"]})
                result = {"path": args["path"], "line": start, "citation": cite, "text": excerpt, "totalLines": len(lines)}
            elif name == "propose_edit" and self.edits:
                path = self.file(args["path"])
                before, after = args["before"], args["after"]
                if not before or not isinstance(after,str) or len(after)>16000 or not any(before in text for text in self.read_ranges.get(args["path"], [])):
                    raise ValueError("Read the exact text first")
                raw = path.read_bytes()
                if raw.decode("utf-8").replace("\r\n","\n").count(before) != 1:
                    raise ValueError("Select a unique replacement")
                token = secrets.token_urlsafe(24)
                proposal = {"id": token, "path": args["path"], "before": before, "after": after}
                with _lock:
                    for key in list(_pending):
                        if _pending[key][0] < time.monotonic():
                            del _pending[key]
                    if len(_pending) >= 100:
                        raise ValueError("Too many pending edits")
                    _pending[token] = (time.monotonic()+900, self.actor, path, hashlib.sha256(raw).digest(), before, after)
                self.proposals.append(proposal)
                result = {"status": "awaiting user review"}
            else:
                raise ValueError("Unknown source tool")
            self.trace.append({"tool": name, "status": "ok"})
            return result
        except (KeyError, ValueError, TypeError, OSError) as exc:
            return {"error": str(exc)}


def apply_edit(actor, token):
    with _lock:
        item = _pending.get(token)
        if not item or item[0] < time.monotonic() or item[1] != actor:
            raise ValueError("Edit has expired or is unavailable")
        _, _, path, digest, before, after = item
        if path.resolve() != path or not path.is_relative_to(workspace()):
            raise ValueError("File moved since review")
        raw = path.read_bytes()
        if hashlib.sha256(raw).digest() != digest or b'<<<<<<< ' in raw:
            raise ValueError("File changed or has an unresolved merge. Request a fresh edit.")
        newline = "\r\n" if b"\r\n" in raw else "\n"
        old, new = [text.replace("\n", newline).encode("utf-8") for text in (before, after)]
        if raw.count(old) != 1:
            raise ValueError("Replacement no longer matches")
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            name = tmp.name
        try:
            Path(name).write_bytes(raw.replace(old, new, 1))
            os.replace(name, path)
        finally:
            Path(name).unlink(missing_ok=True)
        del _pending[token]
        return {"applied": True, "path": str(path.relative_to(workspace()))}
