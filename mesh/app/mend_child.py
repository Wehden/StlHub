"""pymeshfix's repair, run as a CHILD PROCESS and never imported by the service.

Two reasons this is a separate process rather than a function call:

1. **Licence.** STL.Hub is MIT. CFDPlayground's REQ-POL-001 keeps MIT-clean
   product code away from GPL mesh tools by invoking them only across a process
   boundary, and MeshFix (which pymeshfix wraps) is GPL. The wall is the process
   boundary: nothing in `app/` imports this module, it is only ever exec'd.

2. **Memory.** CFDPlayground measured pymeshlab/MeshFix reserving far more
   address space than they touch, and an unbounded run once grew to 111 GB. The
   ceiling here is RLIMIT_DATA, applied before the import.

Protocol: argv is [in_ply, out_ply, memory_bytes]. Exit 0 on success, and print a
one-line JSON summary to stdout. Any failure exits non-zero with a message on
stderr; the parent treats that as "this rung did not apply".
"""

from __future__ import annotations

import json
import resource
import sys


def main() -> int:
    if len(sys.argv) != 4:
        print("usage: mend_child.py <in.ply> <out.ply> <memory_bytes>", file=sys.stderr)
        return 2

    in_ply, out_ply, memory_bytes = sys.argv[1], sys.argv[2], int(sys.argv[3])

    # Before the import, so the allocator never gets the chance to overshoot.
    resource.setrlimit(resource.RLIMIT_DATA, (memory_bytes, memory_bytes))

    import pymeshfix  # noqa: PLC0415 — deliberately after the rlimit
    import trimesh

    mesh = trimesh.load(in_ply, process=False, force="mesh")
    faces_in = len(mesh.faces)

    # remove_smallest_components=False: the caller already split the mesh into
    # bodies and repairs ONE body per invocation. Left at its default (True),
    # MeshFix would discard every body but the largest — which is how you lose
    # half a part and still get a watertight result back.
    #
    # No `verbose` kwarg: pymeshfix 0.18 removed it from repair() (it is a
    # MeshFix() constructor option now), and passing it raises TypeError.
    fixer = pymeshfix.MeshFix(mesh.vertices, mesh.faces)
    fixer.repair(joincomp=False, remove_smallest_components=False)

    # 0.18 exposes points/faces; older releases used v/f.
    vertices = getattr(fixer, "points", None)
    if vertices is None:
        vertices = fixer.v
    faces = fixer.faces if hasattr(fixer, "faces") else fixer.f

    repaired = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    repaired.export(out_ply)

    json.dump(
        {"faces_in": faces_in, "faces_out": len(repaired.faces)},
        sys.stdout,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
