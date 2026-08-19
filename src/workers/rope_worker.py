"""Rope refactoring worker for cclsp.

Speaks newline-delimited JSON-RPC over stdio. Each request computes rope
refactor edits WITHOUT applying them; cclsp applies the returned edits through
its rollback-safe file editor.

Request:  {"id": 1, "method": "move", "params": {...}}
Response: {"id": 1, "result": {...}} or {"id": 1, "error": "message"}

Methods: move, change_signature, function_signature, extract_method,
         extract_variable, inline
"""

import json
import os
import subprocess
import sys
from pathlib import Path

DISABLE_CACHE = os.environ.get("CCLSP_ROPE_NO_CACHE", "").lower() in ("1", "true")

WORKSPACE_MARKERS = ("pyproject.toml", "setup.py", "setup.cfg", ".git", "requirements.txt")
VENV_DIRS = (".venv", "venv", "env")


def _is_inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def get_site_packages(python_executable: str) -> list:
    try:
        result = subprocess.run(
            [
                python_executable,
                "-c",
                "import site; print('\\n'.join(site.getsitepackages()))",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode == 0:
            return [p.strip() for p in result.stdout.strip().split("\n") if p.strip()]
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        pass
    return []


def get_workspace_site_packages(workspace: str) -> list:
    """Discover venv site-packages by directory layout. Never execute them."""
    found = []
    root = Path(workspace)
    for dirname in VENV_DIRS:
        venv = root / dirname
        for site in (
            *venv.glob("lib/python*/site-packages"),
            *venv.glob("lib64/python*/site-packages"),
            venv / "Lib" / "site-packages",
        ):
            if site.is_dir():
                found.append(str(site.resolve()))
    return found


def resolve_python(workspace: str) -> str:
    """Resolve the trusted Python interpreter for a workspace.

    Workspace virtualenv binaries are never executed: a repo can ship a
    malicious `.venv/bin/python`. Use the worker interpreter, or
    CCLSP_ROPE_PYTHON when that path exists outside the workspace.
    """
    configured = os.environ.get("CCLSP_ROPE_PYTHON", "").strip()
    if configured:
        candidate = Path(configured).expanduser()
        if (
            candidate.is_file()
            and os.access(candidate, os.X_OK)
            and not _is_inside(candidate, Path(workspace))
        ):
            return str(candidate.resolve())
    return sys.executable


class RopeWorker:
    def __init__(self):
        self._projects = {}
        self._project_python_paths = {}

    def get_project(self, workspace: str):
        import rope.base.project

        workspace = os.path.abspath(workspace)
        python_executable = resolve_python(workspace)

        if workspace in self._projects:
            if self._project_python_paths.get(workspace) != python_executable:
                self._projects[workspace].close()
                del self._projects[workspace]

        if workspace not in self._projects:
            ropefolder = None if DISABLE_CACHE else ".ropeproject"
            project = rope.base.project.Project(workspace, ropefolder=ropefolder)
            site_packages = get_site_packages(python_executable) + get_workspace_site_packages(
                workspace
            )
            if site_packages:
                project.prefs.set("python_path", site_packages)
            self._projects[workspace] = project
            self._project_python_paths[workspace] = python_executable

        return self._projects[workspace]

    @staticmethod
    def get_resource(project, file_path: str):
        abs_path = os.path.realpath(file_path)
        project_root = project.root.real_path
        if abs_path.startswith(project_root):
            rel_path = os.path.relpath(abs_path, project_root)
        else:
            rel_path = abs_path
        return project.get_resource(rel_path)

    @staticmethod
    def position_to_offset(source: str, line: int, column: int) -> int:
        lines = source.splitlines(keepends=True)
        offset = 0
        for i in range(min(line - 1, len(lines))):
            offset += len(lines[i])
        return offset + column - 1

    @staticmethod
    def find_workspace_for_file(file_path: str) -> str:
        path = Path(file_path).resolve()
        current = path.parent
        while current != current.parent:
            for marker in WORKSPACE_MARKERS:
                if (current / marker).exists():
                    return str(current)
            current = current.parent
        return str(path.parent)

    def _setup(self, file: str, line: int, column: int):
        workspace = self.find_workspace_for_file(file)
        project = self.get_project(workspace)
        resource = self.get_resource(project, file)
        source = resource.read()
        offset = self.position_to_offset(source, line, column)
        return project, resource, source, offset

    @staticmethod
    def _changeset_to_files(changes) -> dict:
        """Extract per-file old/new contents from a rope ChangeSet.

        Resource operations (create/move/delete file) are not yet representable
        and are counted in skipped_operations.
        """
        files = []
        skipped = 0
        for change in getattr(changes, "changes", []):
            resource = getattr(change, "resource", None)
            new_contents = getattr(change, "new_contents", None)
            if resource is not None and new_contents is not None:
                old_contents = getattr(change, "old_contents", None)
                if old_contents is None:
                    old_contents = resource.read()
                files.append(
                    {
                        "path": resource.real_path,
                        "old_content": old_contents,
                        "new_content": new_contents,
                    }
                )
            else:
                skipped += 1
        return {"files": files, "skipped_operations": skipped}

    def move(self, params: dict) -> dict:
        from rope.refactor.move import MoveGlobal

        project, resource, source, offset = self._setup(
            params["file"], params["line"], params["column"]
        )
        destination = params["destination"]
        mover = MoveGlobal(project, resource, offset)

        if destination.endswith(".py"):
            dest_resource = project.get_resource(destination)
        else:
            dest_resource = project.get_resource(destination.replace(".", "/") + ".py")

        result = self._changeset_to_files(mover.get_changes(dest_resource))
        result["destination"] = destination
        return result

    def change_signature(self, params: dict) -> dict:
        from rope.refactor.change_signature import (
            ArgumentAdder,
            ArgumentRemover,
            ArgumentReorderer,
            ChangeSignature,
        )

        project, resource, source, offset = self._setup(
            params["file"], params["line"], params["column"]
        )
        changer = ChangeSignature(project, resource, offset)
        signature = changer.get_args()
        original_params = [arg[0] for arg in signature]

        changers = []
        new_params = params.get("new_params")
        if new_params is not None:
            unknown = [name for name in new_params if name not in original_params]
            if unknown:
                return {
                    "error": f"Unknown parameter(s) for reorder: {', '.join(unknown)}",
                    "current_params": original_params,
                }
            if len(new_params) != len(original_params):
                return {
                    "error": "new_params must list every current parameter in the new order",
                    "current_params": original_params,
                }
            new_order = [original_params.index(name) for name in new_params]
            changers.append(ArgumentReorderer(new_order))

        add_param = params.get("add_param")
        if add_param is not None:
            index = add_param.get("index")
            if index is None:
                index = len(original_params)
            changers.append(ArgumentAdder(index, add_param["name"], add_param.get("default")))

        remove_param = params.get("remove_param")
        if remove_param is not None:
            try:
                changers.append(ArgumentRemover(original_params.index(remove_param)))
            except ValueError:
                return {
                    "error": f"Parameter '{remove_param}' not found in function signature",
                    "current_params": original_params,
                }

        if not changers:
            return {
                "error": "No changes specified. Use new_params, add_param, or remove_param.",
                "current_params": original_params,
            }

        result = self._changeset_to_files(changer.get_changes(changers))
        result["original_params"] = original_params
        return result

    def function_signature(self, params: dict) -> dict:
        from rope.refactor.change_signature import ChangeSignature

        project, resource, source, offset = self._setup(
            params["file"], params["line"], params["column"]
        )
        signature = ChangeSignature(project, resource, offset).get_args()
        params_out = []
        for arg in signature:
            info = {"name": arg[0]}
            if len(arg) > 1 and arg[1] is not None:
                info["default"] = arg[1]
            params_out.append(info)
        return {
            "params": params_out,
            "param_names": [p["name"] for p in params_out],
            "count": len(params_out),
        }

    def _extract_offsets(self, source: str, params: dict) -> tuple:
        start = self.position_to_offset(source, params["start_line"], 1)
        end_line = params["end_line"]
        lines = source.splitlines(keepends=True)
        end = 0
        for i in range(min(end_line, len(lines))):
            end += len(lines[i])
        return start, end

    def extract_method(self, params: dict) -> dict:
        from rope.refactor.extract import ExtractMethod

        project, resource, source, _ = self._setup(params["file"], 1, 1)
        start, end = self._extract_offsets(source, params)
        extractor = ExtractMethod(project, resource, start, end)
        result = self._changeset_to_files(extractor.get_changes(params["name"]))
        result["name"] = params["name"]
        return result

    def extract_variable(self, params: dict) -> dict:
        from rope.refactor.extract import ExtractVariable

        project, resource, source, _ = self._setup(params["file"], 1, 1)
        start, end = self._extract_offsets(source, params)
        extractor = ExtractVariable(project, resource, start, end)
        result = self._changeset_to_files(extractor.get_changes(params["name"]))
        result["name"] = params["name"]
        return result

    def inline(self, params: dict) -> dict:
        from rope.refactor.inline import create_inline

        project, resource, source, offset = self._setup(
            params["file"], params["line"], params["column"]
        )
        result = self._changeset_to_files(create_inline(project, resource, offset).get_changes())
        return result


METHODS = {
    "move": "move",
    "change_signature": "change_signature",
    "function_signature": "function_signature",
    "extract_method": "extract_method",
    "extract_variable": "extract_variable",
    "inline": "inline",
}


def main() -> None:
    worker = RopeWorker()
    out = sys.stdout

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue

        request_id = request.get("id")
        method = request.get("method")
        params = request.get("params") or {}

        if method == "shutdown":
            _respond(out, request_id, {"ok": True})
            break

        attribute = METHODS.get(method)
        if attribute is None:
            _respond(out, request_id, error=f"Unknown method: {method}")
            continue

        try:
            result = getattr(worker, attribute)(params)
            if "error" in result:
                _respond(out, request_id, error=result["error"], extra=result)
            else:
                _respond(out, request_id, result)
        except Exception as error:            _respond(out, request_id, error=str(error))


def _respond(out, request_id, result=None, error=None, extra=None) -> None:
    message = {"id": request_id}
    if error is not None:
        message["error"] = error
        if extra:
            message["data"] = extra
    else:
        message["result"] = result
    out.write(json.dumps(message) + "\n")
    out.flush()


if __name__ == "__main__":
    main()
