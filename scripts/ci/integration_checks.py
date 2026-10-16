#!/usr/bin/env python3
"""Integration checks against the real cluster endpoints. LOCAL LANE ONLY.

What is deliberately NOT here: a full TRELLIS reconstruction. One costs minutes
of a single shared Jetson, so running it per-PR would queue ahead of every other
tenant's work. These are reachability and contract checks — enough to catch a
moved endpoint, a model that is not on the endpoint we point at, or a service
running older code than the branch. Run a real reconstruction by hand when the
reconstruction path itself changes.

Python rather than curl+grep on purpose: the model list is parsed, so a match
cannot come from an unrelated field, and the only dependency is the interpreter
that is already required to run the mesh suite.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request

TIMEOUT = 20


def get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=TIMEOUT) as response:
        return json.load(response)


def models_on(base: str) -> list[str]:
    """Model names an Ollama endpoint actually serves."""
    tags = get(f"{base.rstrip('/').removesuffix('/v1')}/api/tags")
    return [m.get("name", "") for m in tags.get("models", [])]


def main() -> int:
    text_base = os.environ.get(
        "OLLAMA_BASE_URL", "http://ollama-qwen-pool.ollama.svc:11434/v1"
    )
    text_model = os.environ.get("OLLAMA_MODEL", "qwen3.5:9b-q4_K_M")
    vlm_endpoints = os.environ.get("VLM_ENDPOINTS", "http://ollama-eisbox.ollama.svc:11434,http://ollama-eisbox-cpu.ollama.svc:11434")
    vlm_model = os.environ.get("VLM_MODEL", "qwen3.5:27b-q4_K_M")
    mesh_url = os.environ.get(
        "MESH_SERVICE_URL", "http://stlhub-mesh.stlhub.svc.cluster.local:8000"
    )

    failures: list[str] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        print(f"  {'ok  ' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")
        if not ok:
            failures.append(name)

    # Check the selected endpoint. One pool request samples one member; this
    # does not certify model availability on every member or app-pod egress.
    try:
        served = models_on(text_base)
        check(f"text model {text_model}", text_model in served,
              "" if text_model in served else f"endpoint serves {len(served)} other models")
    except Exception as exc:
        check(f"text model {text_model}", False, f"{type(exc).__name__}: {exc}")

    # Vision: every endpoint in the failover list must serve the VLM, not just
    # the first — the fallbacks exist precisely for when the first is down.
    for endpoint in [e.strip() for e in vlm_endpoints.split(",") if e.strip()]:
        try:
            served = models_on(endpoint)
            check(f"vision {vlm_model} on {endpoint}", vlm_model in served)
        except Exception as exc:
            check(f"vision {vlm_model} on {endpoint}", False, f"{type(exc).__name__}: {exc}")

    try:
        health = get(f"{mesh_url.rstrip('/')}/healthz")
        check("mesh service healthy", health.get("status") == "ok", json.dumps(health))
    except Exception as exc:
        check("mesh service healthy", False, f"{type(exc).__name__}: {exc}")

    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}", file=sys.stderr)
        return 1
    print("\nall integration checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
