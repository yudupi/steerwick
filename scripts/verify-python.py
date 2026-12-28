"""Build from a clean SDK tree and exercise the installed wheel on the Node fixture."""
import json
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
source = root / "python"
version = json.loads((root / "package.json").read_text())["version"]
dist = "codex_headless_client-" + version
metadata = dist + ".dist-info/"
package = "codex_headless/"
expected = {package + name for name in ("__init__.py", "client.py", "schema.py", "py.typed")}
expected.update(metadata + name for name in ("licenses/LICENSE", "METADATA", "WHEEL", "RECORD", "top_level.txt"))
with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    clean = work / "python"
    clean.mkdir()
    for name in ("LICENSE", "README.md", "pyproject.toml"):
        shutil.copyfile(source / name, clean / name)
    shutil.copytree(source / package, clean / package, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    subprocess.run([sys.executable, "-m", "build", "--wheel", "--no-isolation", str(clean)], check=True)
    wheel = clean / "dist" / (dist + "-py3-none-any.whl")
    with zipfile.ZipFile(wheel) as archive:
        if set(archive.namelist()) != expected or len(archive.namelist()) != len(expected):
            raise ValueError("Review wheel manifest")
        for name in expected:
            if name.startswith(package) and archive.read(name) != (source / name).read_bytes():
                raise ValueError("Unexpected SDK file " + name)
        if archive.read(metadata + "licenses/LICENSE") != (root / "LICENSE").read_bytes():
            raise ValueError("License mismatch")
        if b"Requires-Dist:" in archive.read(metadata + "METADATA"):
            raise ValueError("Unexpected runtime dependency")
    target = work / "consumer"
    subprocess.run([sys.executable, "-m", "pip", "install", "--no-index", "--no-deps",
                    "--target", str(target), str(wheel)], check=True)
    subprocess.run(["node", "--test", "--test-name-pattern=Python SDK", "test/api.test.js"],
                   cwd=root, env=dict(os.environ, PYTHON=sys.executable,
                                      HEADLESS_TEST_PYTHONPATH=str(target)), check=True)
    (root / "release").mkdir(exist_ok=True)
    shutil.copyfile(wheel, root / "release" / wheel.name)
    print("Verified installed Python SDK", wheel.name)
