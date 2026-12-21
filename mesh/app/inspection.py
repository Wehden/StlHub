"""Read-only analysis of one saved STL in the bounded surface worker."""

import hashlib
from io import BytesIO
from pathlib import Path
import re

import numpy as np

from .condition import load_mesh
from .quality import assess


# Match stlImport.ts. Trimesh's ASCII reader assumes a newline after each
# vertex, while the import grammar accepts arbitrary whitespace between tokens.
_NUMBER = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
_VECTOR = rf"({_NUMBER})\s+({_NUMBER})\s+({_NUMBER})"
_FACET = re.compile(
    rf"\s*facet\s+normal\s+{_VECTOR}\s+outer\s+loop\s+"
    rf"vertex\s+{_VECTOR}\s+vertex\s+{_VECTOR}\s+vertex\s+{_VECTOR}\s+endloop\s+endfacet",
    re.IGNORECASE,
)
_MAX_FACES = 1_000_000


def _ascii_stream(raw: bytes) -> tuple[BytesIO, int]:
    text = raw.decode("utf-8-sig").strip()
    first, last = text.find("\n"), text.rfind("\n")
    if (first < 0 or last <= first
            or not re.fullmatch(r"solid(?:[ \t].*)?", text[:first].rstrip(), re.I)
            or not re.fullmatch(r"endsolid(?:[ \t].*)?", text[last + 1:], re.I)):
        raise ValueError("Invalid ASCII STL")
    stream = BytesIO()
    stream.write(b"solid\n")
    pos, count = first + 1, 0
    limit = np.finfo(np.float32).max.item()
    while pos < last:
        match = _FACET.match(text, pos, last)
        if not match:
            if not text[pos:last].strip():
                break
            raise ValueError("Malformed STL triangle")
        count += 1
        if count > _MAX_FACES:
            raise ValueError("Too many faces")
        tokens = match.groups()
        if any(not abs(float(token)) <= limit for token in tokens):
            raise ValueError("Non-finite STL data")
        # Keep the input decimals, including sub-float32 differences.
        stream.write(("facet normal %s %s %s\nouter loop\nvertex %s %s %s\n"
                      "vertex %s %s %s\nvertex %s %s %s\nendloop\nendfacet\n"
                      % tokens).encode("ascii"))
        pos = match.end()
    if not count:
        raise ValueError("Empty STL")
    stream.write(b"endsolid\n")
    stream.seek(0)
    return stream, count


def load_saved_stl(path: Path):
    if path.suffix.lower() != ".stl" or not 0 < path.stat().st_size <= 64 * 1024 * 1024:
        raise ValueError("Expected an STL up to 64 MiB")
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    count = int.from_bytes(raw[80:84], "little")
    if len(raw) == 84 + 50 * count:
        if not 0 < count <= _MAX_FACES:
            raise ValueError("Invalid STL face count")
        # Trimesh can discard malformed normals. Check every original record.
        records = np.ndarray((count, 12), dtype="<f4", buffer=raw, offset=84, strides=(50, 4))
        if not np.isfinite(records).all():
            raise ValueError("Non-finite STL data")
        stream = BytesIO(raw)
    else:
        stream, count = _ascii_stream(raw)
    # Welding scales vertices to int64. Refuse overflow instead of merging
    # unrelated extreme coordinates into the same integer.
    with stream, np.errstate(invalid="raise", over="raise"):
        mesh = load_mesh(stream)
    if len(mesh.faces) != count or not np.isfinite(mesh.vertices).all():
        raise ValueError("Incomplete or invalid mesh")
    return mesh, digest


def inspect_stl(path: Path) -> dict:
    mesh, digest = load_saved_stl(path)
    count = len(mesh.faces)
    closed, wound = bool(mesh.is_watertight), bool(mesh.is_winding_consistent)
    positive = None
    if closed and wound:
        if not np.isfinite(mesh.volume):
            raise ValueError("Invalid volume")
        positive = bool(mesh.volume > 0)
    return dict(schema=1, sha256=digest, faces=count, watertight=closed,
                flat=bool(count == 1 or np.any(mesh.extents == 0)),
                winding_consistent=wound, positive_volume=positive, quality=assess(mesh, locate=True))
