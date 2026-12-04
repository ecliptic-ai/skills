"""Prepare the shared Cadence beat detector environment for this installation."""
from pathlib import Path
import sqlite3
import subprocess
import sys


def ensure_venv(python: Path) -> None:
    venv = python.parent.parent
    data = venv.parent
    requirements = Path(__file__).with_name("requirements.txt")
    stamp = data / "requirements.txt"
    expected = requirements.read_bytes()
    data.mkdir(parents=True, exist_ok=True)
    # Multiple editor sessions can request the first install together. SQLite's
    # write lock is shared across processes and released if the installer exits.
    with sqlite3.connect(data / "venv-lock.sqlite", timeout=600) as lock:
        lock.execute("BEGIN IMMEDIATE")
        if python.is_file() and stamp.is_file() and stamp.read_bytes() == expected:
            return
        stamp.unlink(missing_ok=True)
        print("cadence: installing Python beat detector dependencies…", file=sys.stderr)
        subprocess.run([sys.executable, "-m", "venv", venv], check=True)
        subprocess.run([python, "-m", "pip", "install", "--quiet", "-r", requirements], check=True)
        stamp.write_bytes(expected)


if __name__ == "__main__":
    ensure_venv(Path(sys.argv[1]))
