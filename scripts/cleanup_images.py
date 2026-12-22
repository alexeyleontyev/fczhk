"""Retain the two committed FCZHK releases on the production Docker host."""

import argparse
import fcntl
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = "ghcr.io/alexeyleontyev/fczhk"
DIGEST = re.compile(re.escape(REPO) + r"@sha256:[0-9a-f]{64}")
LOCAL = Path(".local")
SERVICES = {"/fczhk-app-1", "/fczhk-worker-1"}


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=90).splitlines()


def protected_images(current, previous):
    live, rollback = docker("image", "inspect", "--format", "{{.Id}}", current, previous)
    if not live or not rollback or live == rollback:
        raise ValueError("Expected two distinct local release images")

    # Include stopped containers. Only read the fields we need, never their environment.
    containers = docker("container", "ls", "--all", "--quiet", "--no-trunc")
    fields = "{{.Name}} {{.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}"
    protected = {live, rollback}
    healthy = set()
    for row in docker("container", "inspect", "--format", fields, *containers):
        name, image, state, health = row.split()
        protected.add(image)
        if image == live and state == "running" and health == "healthy":
            healthy.add(name)
    if not SERVICES <= healthy:
        raise ValueError("App and worker must both be healthy on the committed image")
    return protected


def check_readiness():
    ready = subprocess.check_output(
        [
            "curl",
            "-qfsS",
            "--max-time",
            "10",
            "--resolve",
            "fczhk.top:443:127.0.0.1",
            "https://fczhk.top/api/health/ready",
        ],
        timeout=15,
    )
    if json.loads(ready) != {"status": "ok", "worker": True}:
        raise ValueError("FCZHK is not ready")


def cleanup(apply):
    current = (LOCAL / "release-image").read_text().strip()
    previous = (LOCAL / "previous-image").read_text().strip()
    if not DIGEST.fullmatch(current) or not DIGEST.fullmatch(previous):
        raise ValueError("Missing or invalid FCZHK release digest")
    if current == previous or current != (LOCAL / "attempted-image").read_text().strip():
        print("Skipping cleanup after rollback or incomplete deployment")
        return

    protected = protected_images(current, previous)
    check_readiness()
    print(f"Keeping current {current} and previous {previous}")
    images = docker("image", "ls", "--quiet", "--no-trunc", "--filter", f"reference={REPO}")
    candidates = sorted(set(images) - protected)
    if not candidates:
        print("No unused older FCZHK images")
        return

    for image in candidates:
        # A digest-only pull can also appear in RepoTags on the containerd image store.
        info = json.loads(docker("image", "inspect", "--format", "{{json .}}", image)[0])
        refs = set(info["RepoTags"] or []) | set(info["RepoDigests"] or [])
        if (
            info["Id"] != image
            or not refs
            or not all(ref.startswith(REPO + ":") or DIGEST.fullmatch(ref) for ref in refs)
        ):
            print(f"Skipping shared or unrelated image {image}")
            continue
        # Removing the last tag also removes its associated repo digest.
        tags = {ref for ref in refs if ref.startswith(REPO + ":")}
        for ref in sorted(tags or refs):
            print(f"{'Removing' if apply else 'Would remove'} {ref}", flush=True)
            if apply:
                docker("image", "rm", "--no-prune", ref)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Delete candidates (default: preview)")
    args = parser.parse_args()
    # The path notification can arrive before the deployment finishes writing its markers.
    with (LOCAL / "deploy.lock").open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        cleanup(args.apply)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"FCZHK image cleanup failed: {error}")
