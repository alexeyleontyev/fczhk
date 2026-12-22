"""Exercise the host cleanup without connecting to a Docker daemon."""

import json
import runpy
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "cleanup_images.py"
REPO = "ghcr.io/alexeyleontyev/fczhk"
CURRENT, PREVIOUS, OLD, STOPPED, SHARED, TAGGED = ["sha256:" + c * 64 for c in "abcdef"]


@pytest.fixture
def host(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    state = Path(".local")
    state.mkdir()
    (state / "deploy.lock").touch()
    for name, image in {
        "release-image": CURRENT,
        "previous-image": PREVIOUS,
        "attempted-image": CURRENT,
    }.items():
        (state / name).write_text(f"{REPO}@{image}\n")
    removed = []
    containers = {
        "app": f"/fczhk-app-1 {CURRENT} running healthy",
        "worker": f"/fczhk-worker-1 {CURRENT} running healthy",
        "offline": f"/offline {STOPPED} exited none",
    }
    ready = {"status": "ok", "worker": True}

    def command(cmd, **kwargs):
        if cmd[0] == "curl":
            return json.dumps(ready).encode()
        assert cmd[0] == "docker"
        action = cmd[1:3]
        if action == ["container", "ls"]:
            assert "--all" in cmd
            return "\n".join(containers)
        if action == ["container", "inspect"]:
            return "\n".join(containers[key] for key in cmd[5:])
        if action == ["image", "ls"]:
            assert f"reference={REPO}" in cmd
            return "\n".join([CURRENT, PREVIOUS, OLD, STOPPED, SHARED, TAGGED, TAGGED])
        if action == ["image", "inspect"]:
            if cmd[-2:] == [f"{REPO}@{CURRENT}", f"{REPO}@{PREVIOUS}"]:
                return f"{CURRENT}\n{PREVIOUS}"
            image = cmd[-1]
            digest = f"{REPO}@{image}"
            tags = {
                OLD: [digest],  # containerd also reports digest-only pulls as tags
                SHARED: ["another/project:latest"],
                TAGGED: [f"{REPO}:" + "f" * 40],
            }
            return json.dumps({"Id": image, "RepoTags": tags[image], "RepoDigests": [digest]})
        assert cmd[:4] == ["docker", "image", "rm", "--no-prune"] and len(cmd) == 5
        removed.append(cmd[-1])
        return ""

    monkeypatch.setattr(subprocess, "check_output", command)
    cleanup = runpy.run_path(str(SCRIPT))["cleanup"]
    return cleanup, removed, containers, ready


def test_cleanup_keeps_rollbacks_and_shared_or_in_use_images(host, capsys):
    cleanup, removed, _, _ = host
    cleanup(False)
    assert not removed
    assert f"Would remove {REPO}@{OLD}" in capsys.readouterr().out
    cleanup(True)
    assert removed == [f"{REPO}@{OLD}", f"{REPO}:" + "f" * 40]


def test_rollback_and_unfinished_release_do_not_trigger_deletion(host):
    cleanup, removed, _, _ = host
    Path(".local/attempted-image").write_text(f"{REPO}@{OLD}")
    cleanup(True)
    Path(".local/attempted-image").write_text(f"{REPO}@{CURRENT}")
    Path(".local/previous-image").write_text(f"{REPO}@{CURRENT}")
    cleanup(True)
    assert not removed


@pytest.mark.parametrize("failure", ["missing", "foreign", "worker", "readiness"])
def test_cleanup_fails_closed(host, failure):
    cleanup, removed, containers, ready = host
    if failure == "missing":
        Path(".local/previous-image").unlink()
    elif failure == "foreign":
        Path(".local/previous-image").write_text(f"ghcr.io/example/other@{PREVIOUS}")
    elif failure == "worker":
        containers["worker"] = f"/fczhk-worker-1 {PREVIOUS} running healthy"
    else:
        ready["worker"] = False
    with pytest.raises((FileNotFoundError, ValueError)):
        cleanup(True)
    assert not removed
