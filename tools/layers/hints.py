"""Inspection hints for a single centred model in the fixed 0.2 mm pilot.

Probe the intended layer grid, including heights with no emitted paths.
A nearby extrusion can mask a missing wall. Absence of hints proves nothing.
"""
import numpy as np
import shapely

_RECORD = np.dtype([("layer", "<u2"), ("role", "u1"), ("xy", "<u2", (2, 2))])
_HEIGHT = 0.2
_PITCH = 0.15
_DISTANCE = 0.70
_MAX_POINTS = 24_000
_MAX_SECTION = 8192
_MAX_PAIRS = 24_000_000


def _section(triangles, low, high, z):
    """Intersect each crossing face using a common half-open edge rule."""
    crossing = (low < z) & (high >= z)
    if (not crossing.any() or crossing.sum() > _MAX_SECTION
            or np.any(np.abs(triangles[:, :, 2] - z) < 1e-5)):
        return None
    faces = triangles[crossing].astype(np.float64)
    start = faces.reshape(-1, 3)
    end = np.roll(faces, 1, axis=1).reshape(-1, 3)
    cut = (start[:, 2] < z) != (end[:, 2] < z)
    start, end = start[cut], end[cut]
    delta = end - start
    xy = start[:, :2] + delta[:, :2] * ((z - start[:, 2:]) / delta[:, 2:])
    lines = xy.reshape(-1, 2, 2)
    lengths = np.linalg.norm(lines[:, 0] - lines[:, 1], axis=1)
    # Require closed, unbranched chains. Preserve interior loops (holes).
    _, degrees = np.unique(xy.round(5), axis=0, return_counts=True)
    if (lengths <= 1e-8).any() or (degrees != 2).any():
        return None
    # Crossing loops can still have degree two at every vertex.
    if not shapely.is_simple(shapely.multilinestrings(lines.round(5))):
        return None
    return lines, lengths


def _issue(section, offset, records, layer):
    lines, lengths = section
    cumulative = lengths.cumsum()
    total = cumulative[-1]
    count = int(np.ceil(total / _PITCH))
    # Also bound worst-case tree work when every segment overlaps every
    # query. Skip this height rather than silently thinning either input.
    if count > _MAX_POINTS or len(records) > 20_000 or count * len(records) > _MAX_PAIRS:
        return None
    # Equal arc length weighting avoids over-counting fine tessellation.
    along = (np.arange(count) + 0.5) * total / count
    ids = np.searchsorted(cumulative, along)
    a, b = lines[ids, 0], lines[ids, 1]
    points = b + (a - b) * ((cumulative[ids] - along) / lengths[ids])[:, None] + offset

    distant = np.ones(count, dtype=bool)
    if len(records):
        # Include gap fill and infill. A missing perimeter label with
        # nearby material is insufficient evidence for a location hint.
        paths = records["xy"].astype(np.float64) * 0.005
        tree = shapely.STRtree(shapely.linestrings(paths))
        pairs, distances = tree.query_nearest(
            shapely.points(points), max_distance=_DISTANCE, all_matches=False, return_distance=True
        )
        distant[pairs[0, distances <= _DISTANCE]] = False
    missing = total * distant.mean()
    if missing < 5 or missing <= total * 0.10:
        return 0, None
    x, y = points[distant][0]
    return float(missing), {"layer": layer, "x": round(float(x), 3), "y": round(float(y), 3)}


def hints(triangles, packed):
    """Sample up to 20 unique heights. Ambiguous heights count as attempted."""
    if (not isinstance(triangles, np.ndarray) or triangles.dtype != np.dtype("<f4")
            or triangles.shape[1:] != (3, 3) or not 0 < len(triangles) <= 1_000_000
            or not np.isfinite(triangles).all()):
        raise ValueError("Invalid triangle buffer")
    if len(packed) % _RECORD.itemsize or len(packed) > 1_000_000 * _RECORD.itemsize:
        raise ValueError("Invalid path buffer")
    records = np.frombuffer(packed, dtype=_RECORD)
    if (np.any(records["layer"] < 1) or np.any(records["layer"] > 1280)
            or np.any(records["role"] < 1) or np.any(records["role"] > 3)
            or np.any(records["xy"] > 51200)):
        raise ValueError("Invalid packed path")
    lower = triangles.min(axis=(0, 1)).astype(float)
    upper = triangles.max(axis=(0, 1)).astype(float)
    if np.any(upper - lower > 256) or np.any(upper <= lower):
        raise ValueError("Unsupported model dimensions")
    offset = 128 - (lower[:2] + upper[:2]) / 2
    low = triangles[:, :, 2].min(axis=1).astype(float)
    high = triangles[:, :, 2].max(axis=1).astype(float)
    layers = int(np.floor((upper[2] - lower[2]) / _HEIGHT + 0.5))
    n = min(layers, 20)
    issues = []
    ambiguous = 0
    for i in range(n):
        layer = 1 + (2 * i + 1) * layers // (2 * n)
        z = lower[2] + (layer - 0.5) * _HEIGHT
        section = _section(triangles, low, high, z)
        result = None
        if section is not None:
            result = _issue(section, offset, records[records["layer"] == layer], layer)
        if result is None:
            ambiguous += 1
        elif result[1] is not None:
            issues.append(result)
    issues.sort(key=lambda item: item[0], reverse=True)
    return {"sampled": n, "ambiguous": ambiguous, "issues": [item[1] for item in issues[:3]]}
