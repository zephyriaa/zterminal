"""One job per process. Wait until the controller has attached OS resource limits."""
import json
import os
from pathlib import Path
import sys
import time


def atomic(path, value):
    temporary = path.with_suffix(".tmp")
    encoded = json.dumps(value, allow_nan=False, ensure_ascii=False).encode("utf-8")
    if os.name != "nt":
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(temporary, flags, 0o600)
        with os.fdopen(fd, "wb") as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(encoded)
    else:
        temporary.write_bytes(encoded)
    # On Windows the controller's short read can hold a handle without delete
    # sharing. Keep the previous complete JSON visible while that reader closes.
    deadline = time.monotonic() + .5
    while True:
        try:
            os.replace(temporary, path)
            return
        except PermissionError as error:
            if os.name != 'nt' or getattr(error, 'winerror', None) not in (5, 32, 33) or time.monotonic() >= deadline:
                raise
            time.sleep(.01)


def main():
    if sys.stdin.readline().strip() != "run":
        return 2
    folder = Path(sys.argv[1])
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import engine
        request = json.loads((folder / "request.json").read_text(encoding="utf-8"))
        if request.get("operation") == "research_analysis":
            from research_analysis import execute_analysis
            result = execute_analysis(request, lambda status: atomic(folder / "status.json", status))
        elif request.get("operation") == "monte_carlo":
            import analytics
            result = analytics.monte_carlo(request["result"], request["simulations"], request["seed"])
        elif request.get("operation") == "indicator":
            result = engine.execute_indicator(request, lambda stage: atomic(folder / "status.json", {"stage": stage}))
        else:
            result = engine.execute(request, lambda stage: atomic(folder / "status.json", {"stage": stage}))
        atomic(folder / "result.json", result)
        return 0
    except BaseException as error:
        # Syntax/name errors in strategy.py carry editor positions.
        import traceback
        details = {"message": f"{type(error).__name__}: {error}"}
        if hasattr(error, "research_trials"):
            details["detail"] = json.dumps({"trials": error.research_trials}, allow_nan=False)[:32768]
        frames = [f for f in traceback.extract_tb(error.__traceback__) if f.filename in ("strategy.py", "indicator.py")]
        if isinstance(error, SyntaxError):
            details.update(line=error.lineno, column=error.offset)
        elif frames:
            details["line"] = frames[-1].lineno
        atomic(folder / "status.json", {"stage": "failed", "diagnostic": details})
        return 1


if __name__ == "__main__":
    sys.exit(main())
