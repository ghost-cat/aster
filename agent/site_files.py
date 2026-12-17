"""Persist and inspect generated static sites on the Agent's data volume."""
import json
import os
import re
import shutil
import tempfile
from html import unescape
from pathlib import Path

IDENTIFIER = re.compile(r"[a-f0-9]{32}\Z")
SEGMENT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}\Z")
MAX_FILES = 256
MAX_BYTES = 1_200_000
STYLE = re.compile(r"<style\b[^>]*>(.*?)</style\s*>", re.I | re.S)
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script\s*>", re.I | re.S)
LOCAL_STYLE = re.compile(r'<link\s+rel="stylesheet"\s+href="([^"]+)"\s*/?>', re.I)
LOCAL_SCRIPT = re.compile(r'<script\s+src="([^"]+)"\s*>\s*</script\s*>', re.I)
JSON_SCRIPT_TYPE = re.compile(r'\btype=["\']application/(?:ld\+)?json["\']', re.I)


def valid_path(path):
    parts = path.split("/") if isinstance(path, str) else []
    return (
        1 <= len(parts) <= 8
        and all(SEGMENT.fullmatch(part) for part in parts)
        and (path == "index.html" or Path(path).suffix in {".css", ".js"})
    )


def split_document(html):
    """Convert an inline document returned by a legacy model into real files."""
    files = {}

    def stylesheet(match):
        path = f"styles/style-{len(files) + 1}.css"
        files[path] = match[1]
        return f'<link rel="stylesheet" href="{path}">'

    def script(match):
        attributes = match[1].strip()
        if attributes and not re.fullmatch(r"""type=["'](?:text|application)/javascript["']""", attributes, re.I):
            return match[0]
        path = f"scripts/script-{len(files) + 1}.js"
        files[path] = match[2]
        return f'<script src="{path}"></script>'

    html = STYLE.sub(stylesheet, html)
    if not files:
        files["styles/main.css"] = ""
        html = re.sub(
            r"</head\s*>",
            '<link rel="stylesheet" href="styles/main.css"></head>',
            html,
            count=1,
            flags=re.I,
        )
    files["index.html"] = SCRIPT.sub(script, html)
    return files


def parse_output(raw, previous):
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^\s*```[^\n]*\n|\n```\s*$", "", raw).strip()
    if raw.startswith("{"):
        result = json.loads(raw)
        changes = result.get("files")
        removals = result.get("remove", [])
        if not isinstance(changes, dict) or not changes or not isinstance(removals, list):
            raise ValueError("Return a files object and an optional remove array.")
        if not all(valid_path(path) for path in removals):
            raise ValueError("Use valid relative paths in remove.")
        removed_paths = set(removals)
        files = {path: value for path, value in previous.items() if path not in removed_paths}
        files.update(changes)
    else:
        if previous:
            raise ValueError("Return a JSON file patch to preserve the existing project files.")
        start = re.search(r"<!doctype\s+html[^>]*>|<html\b", raw, re.I)
        end = raw.lower().rfind("</html>")
        if not start or end < start.start():
            raise ValueError("Return the requested project files as JSON.")
        files = split_document(raw[start.start():end + 7])
    validate_files(files)
    return files


def validate_files(files):
    if "index.html" not in files or len(files) > MAX_FILES:
        raise ValueError("Include index.html and use at most 256 files.")
    total_bytes = 0
    for path, content in files.items():
        if not valid_path(path) or not isinstance(content, str):
            raise ValueError("Use safe relative paths and text content for HTML, CSS and JS files.")
        if any(parent.as_posix() in files for parent in Path(path).parents):
            raise ValueError("A file path cannot also be a directory.")
        closing_tag = {".js": "</script", ".css": "</style"}.get(Path(path).suffix)
        if closing_tag and closing_tag in content.lower():
            raise ValueError("Avoid literal closing HTML tags in CSS or JavaScript.")
        total_bytes += len(content.encode("utf-8"))
        if total_bytes > MAX_BYTES:
            raise ValueError("Keep the whole site below 1.2 MB.")


def preview_document(files):
    index = files["index.html"]

    def inline_resource(match, extension, element):
        path = unescape(match[1])
        if not valid_path(path) or not path.endswith(extension) or path not in files:
            raise ValueError(f"Link a corresponding local {extension} file from index.html.")
        return f"<{element}>{files[path]}</{element}>"

    html, stylesheet_count = LOCAL_STYLE.subn(lambda match: inline_resource(match, ".css", "style"), index)
    html, script_count = LOCAL_SCRIPT.subn(lambda match: inline_resource(match, ".js", "script"), html)
    if not stylesheet_count or not script_count:
        raise ValueError('Link CSS with <link rel="stylesheet" href="..."> and JS with <script src="..."></script>.')
    has_inline_script = any(
        match[2].strip() and not JSON_SCRIPT_TYPE.search(match[1])
        for match in SCRIPT.finditer(index)
    )
    if STYLE.search(index) or has_inline_script:
        raise ValueError("Keep executable scripts and styles in separate files.")
    return html


class SiteFiles:
    def __init__(self, root):
        self.root = Path(root)

    def directory(self, project, version):
        if not IDENTIFIER.fullmatch(project) or not IDENTIFIER.fullmatch(version):
            raise ValueError("无效的项目或文件编号。")
        return self.root / project / version

    def write(self, project, version, files):
        validate_files(files)
        target = self.directory(project, version)
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = Path(tempfile.mkdtemp(prefix=".site-", dir=self.root))
        try:
            for name, content in files.items():
                path = temporary / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("x", encoding="utf-8", newline="") as stream:
                    stream.write(content)
                    stream.flush()
                    os.fsync(stream.fileno())
            temporary.rename(target)
        finally:
            if temporary.exists():
                shutil.rmtree(temporary)

    def paths(self, project, version):
        folder = self.directory(project, version)
        if not (folder / "index.html").is_file():
            raise FileNotFoundError
        names = (path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file())
        return sorted(name for name in names if valid_path(name))

    def read(self, project, version, name):
        folder = self.directory(project, version)
        if not valid_path(name):
            raise ValueError("无效的文件路径。")
        path = folder / name
        if not path.resolve().is_relative_to(folder.resolve()):
            raise ValueError("无效的文件路径。")
        return path.read_bytes().decode("utf-8")

    def load(self, project, version):
        return {name: self.read(project, version, name) for name in self.paths(project, version)}

    def tree(self, project, version):
        root_nodes = []
        for path in self.paths(project, version):
            siblings = root_nodes
            parts = path.split("/")
            for index, name in enumerate(parts[:-1], start=1):
                directory = next((node for node in siblings if node["name"] == name), None)
                if directory is None:
                    directory = {"name": name, "path": "/".join(parts[:index]), "type": "directory", "children": []}
                    siblings.append(directory)
                siblings = directory["children"]
            siblings.append({"name": parts[-1], "path": path, "type": "file"})
        return root_nodes
