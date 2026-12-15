"""Installer argument validation must run before setup or downloads."""

import subprocess
from pathlib import Path

import pytest

INSTALLER = Path(__file__).resolve().parents[1] / "install.sh"


@pytest.mark.parametrize("size", [None, "", "invalid"])
def test_installer_requires_explicit_size(tmp_path, size):
    home = tmp_path / "models"
    env = {"HOME": str(tmp_path), "AMPHION_HOME": str(home), "PATH": str(tmp_path)}
    if size is not None:
        env["SIZE"] = size
    result = subprocess.run(
        ["/bin/bash", str(INSTALLER)], env=env, capture_output=True, text=True, check=False,
    )
    assert result.returncode == 1
    assert "SIZE=9B bash mac/install.sh" in result.stderr
    assert not home.exists()
