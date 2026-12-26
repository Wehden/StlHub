"""Offline example slice. Called in its own process group with a clean environment."""
import hashlib
import json
from pathlib import Path
import resource
import struct
import subprocess
import sys


def limits():
    for kind, value in (
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_CPU, 55),
        (resource.RLIMIT_AS, 3 * 1024**3),
        (resource.RLIMIT_FSIZE, 64 * 1024**2),
        (resource.RLIMIT_NOFILE, 128),
    ):
        resource.setrlimit(kind, (value, value))


def read_model(data):
    """Read validated binary STL only. Strip user header and normalize Z on the bed."""
    import numpy as np
    if not 134 <= len(data) <= 50_000_084:
        raise ValueError("unsupported size")
    count, = struct.unpack_from("<I", data, 80)
    if count * 50 + 84 != len(data):
        raise ValueError("binary STL required")
    faces = np.frombuffer(data, offset=84, dtype=[("normal", "<f4", 3), ("xyz", "<f4", (3, 3)), ("attr", "<u2")]).copy()
    vertices = faces["xyz"]
    if not np.isfinite(vertices).all() or np.abs(vertices).max() > 10_000:
        raise ValueError("invalid coordinate")
    lo, hi = vertices.min(axis=(0, 1)), vertices.max(axis=(0, 1))
    size = hi.astype(float) - lo
    if min(size) < 0.2 or max(size) > 250:
        raise ValueError("model does not fit")
    # Make the placement unambiguous even for an elevated import.
    vertices[:, :, 2] -= lo[2]
    faces["normal"] = 0
    faces["attr"] = 0
    with Path("model.stl").open("wb") as out:
        out.write(bytes(80) + struct.pack("<I", count))
        faces.tofile(out)
    return vertices


def main():
    limits()
    from hints import hints
    from path_parser import parse, PROFILES
    data = Path("source").read_bytes()
    vertices = read_model(data)
    command = [
        sys.argv[1], "--export-gcode", "--center", "128,128",
        "--bed-shape", "0x0,256x0,256x256,0x256", "--max-print-height", "256",
        "--layer-height", "0.2", "--first-layer-height", "0.2",
        "--nozzle-diameter", "0.4", "--filament-diameter", "1.75",
        "--perimeters", "2", "--perimeter-generator", "classic",
        "--fill-density", "15%", "--no-thin-walls", "--skirts", "0",
        "--retract-length", "0", "--retract-lift", "0", "--use-relative-e-distances",
        "--start-gcode", "", "--end-gcode", "", "--output", "paths.gcode", "model.stl",
    ]
    subprocess.run(command, check=True, stdin=subprocess.DEVNULL, timeout=45)
    packed = parse(Path("paths.gcode"), "classic")
    if not packed:
        raise ValueError("no paths")
    summary = hints(vertices, packed)
    header = json.dumps({
        "profile": "prusa-2.5-classic-v1", "config": PROFILES["classic"],
        "sha256": hashlib.sha256(data).hexdigest(), **summary,
    }, allow_nan=False, separators=(",", ":")).encode()
    if len(header) > 2048:
        raise ValueError("metadata too large")
    Path("result").write_bytes(struct.pack("<I", len(header)) + header + packed)


if __name__ == "__main__":
    main()
