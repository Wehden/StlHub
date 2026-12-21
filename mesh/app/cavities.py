"""Explicitly fill fully enclosed voids by retaining the outer STL records.

No remeshing or boolean approximation. Accept only disjoint embedded shells
with a single positive exterior and one level of negative inner boundaries.
"""
from hashlib import sha256
from time import monotonic

import numpy as np

from .condition import component_labels
from .inspection import load_saved_stl
from .quality import _singular_vertices

MAX_FACES = 250_000
MAX_GROUPS = 8
MAX_PAIRS = 2_000_000
MAX_RAY_TESTS = 4_000_000
TIME_LIMIT = 120
# Every finite binary32 coordinate is an exact multiple of this unit's inverse.
UNIT = 1 << 149
DIRECTIONS = ((1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 7, 19), (13, -5, 3))
LIMIT = "Too much detail to verify enclosed spaces"
NESTING = "Choose one closed model with separate, fully enclosed cavities"


class CavityRefusal(ValueError):
    """An explanation safe to show when no result was produced."""


def _sub(a, b):
    return a[0] - b[0], a[1] - b[1], a[2] - b[2]


def _cross(a, b):
    return (a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0])


def _dot(a, b):
    return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]


def _det(a, b, c):
    return _dot(a, _cross(b, c))


def _in_wedge(a, b, v):
    normal = _cross(a, b)
    return _dot(_cross(a, v), normal) >= 0 and _dot(_cross(v, b), normal) >= 0


def _overlap(a, b):
    """Any contact beyond the shared simplex of two nondegenerate facets."""
    shared = set(a).intersection(b)
    if len(shared) == 3:
        return True
    if len(shared) == 2:
        # Only coplanar faces on the same side of the edge can overlap.
        x, y = shared
        u, = (_sub(p, x) for p in a if p not in shared)
        v, = (_sub(p, x) for p in b if p not in shared)
        edge = _sub(y, x)
        return _det(edge, u, v) == 0 and _dot(_cross(edge, u), _cross(edge, v)) > 0
    if shared:
        # Rays of the two incident triangles meet away from the shared
        # point iff their cones have a common nonzero direction. The four
        # signed minors span the nullspace of [u v -w -z] in rank three.
        x, = shared
        u, v = (_sub(p, x) for p in a if p != x)
        w, z = (_sub(p, x) for p in b if p != x)
        minors = (_det(v, w, z), -_det(u, w, z), -_det(u, v, z), _det(u, v, w))
        if any(minors):
            return min(minors) >= 0 or max(minors) <= 0
        return (_in_wedge(u, v, w) or _in_wedge(u, v, z) or
                _in_wedge(w, z, u) or _in_wedge(w, z, v))

    # Separating axes for two triangles. Include in-plane separators for
    # coplanar pairs. A zero-width contact is an intersection.
    ea = [_sub(a[(i + 1) % 3], p) for i, p in enumerate(a)]
    eb = [_sub(b[(i + 1) % 3], p) for i, p in enumerate(b)]
    na, nb = _cross(*ea[:2]), _cross(*eb[:2])
    axes = [na, nb] + [_cross(x, y) for x in ea for y in eb]
    if _cross(na, nb) == (0, 0, 0):
        axes.extend(_cross(na, x) for x in ea + eb)
    for axis in axes:
        p = [_dot(axis, v) for v in a]
        q = [_dot(axis, v) for v in b]
        if min(p) > max(q) or min(q) > max(p):
            return False
    return True


def _deadline(end):
    if monotonic() >= end:
        raise CavityRefusal(LIMIT)


def _check_intersections(mesh, triangles, end):
    # Bounds are unrounded float32 positions promoted exactly to float64.
    # R-tree queries include contacts. Test each distinct pair once.
    tree = mesh.triangles_tree
    boxes = np.column_stack((mesh.triangles.min(axis=1), mesh.triangles.max(axis=1)))
    pairs = visits = 0
    for i, box in enumerate(boxes):
        if i % 128 == 0:
            _deadline(end)
        for j in tree.intersection(box):
            visits += 1
            if visits > 2 * MAX_PAIRS + len(triangles):
                raise CavityRefusal(LIMIT)
            if i >= j:
                continue
            pairs += 1
            if pairs > MAX_PAIRS:
                raise CavityRefusal(LIMIT)
            if pairs % 4096 == 0:
                _deadline(end)
            if _overlap(triangles[i], triangles[j]):
                raise CavityRefusal("Surfaces touch or cross, so the cavities are uncertain")


def _hit(origin, direction, triangle):
    # Integer Möller–Trumbore. Retry a ray that hits an edge or might
    # follow a face. A parallel ray outside the plane is an ordinary miss.
    a, b, c = triangle
    e, f, t = _sub(b, a), _sub(c, a), _sub(origin, a)
    normal = _cross(e, f)
    den = -_dot(normal, direction)
    depth = _dot(normal, t)
    if den == 0:
        return None if depth == 0 else False
    if depth * den <= 0:
        return False
    u = _det(t, direction, f)
    v = _det(direction, t, e)
    if den < 0:
        u, v, den = -u, -v, -den
    edge = min(u, v, den - u - v)
    return None if edge == 0 else edge > 0


def _inside(point, boundary, triangles, end, budget):
    for direction in DIRECTIONS:
        budget[0] -= len(boundary)
        if budget[0] < 0:
            raise CavityRefusal(LIMIT)
        crossings = 0
        for pos, i in enumerate(boundary):
            if pos % 4096 == 0:
                _deadline(end)
            hit = _hit(point, direction, triangles[i])
            if hit is None:
                break
            crossings += hit
        else:
            return bool(crossings % 2)
    raise CavityRefusal("Couldn’t tell which spaces are fully enclosed")


def _verify_groups(mesh, labels, count, end):
    # The input has already been matched to the source binary32 records.
    vertices = [tuple(int(float(n) * UNIT) for n in p) for p in mesh.vertices]
    triangles = [(vertices[i], vertices[j], vertices[k]) for i, j, k in mesh.faces]
    groups = [np.flatnonzero(labels == c) for c in range(count)]
    volumes = []
    for group in groups:
        signed = 0
        for i in group:
            a, b, c = triangles[i]
            if _cross(_sub(b, a), _sub(c, a)) == (0, 0, 0):
                raise CavityRefusal("The source has collapsed faces")
            signed += _det(a, b, c)
        volumes.append(signed)
    if sum(v > 0 for v in volumes) != 1 or 0 in volumes or sum(volumes) <= 0:
        raise CavityRefusal(NESTING)
    outer = int(np.argmax(volumes))
    bounds = [mesh.triangles[g] for g in groups]
    low = np.array([t.min(axis=(0, 1)) for t in bounds])
    high = np.array([t.max(axis=(0, 1)) for t in bounds])
    for i in range(count):
        if i != outer and (np.any(low[i] <= low[outer]) or np.any(high[i] >= high[outer])):
            raise CavityRefusal(NESTING)
    _check_intersections(mesh, triangles, end)
    # Once embeddedness and disjointness are established, a connected
    # surface lies entirely on the same side as any one of its vertices.
    budget = [MAX_RAY_TESTS]
    for i, group in enumerate(groups):
        for j, boundary in enumerate(groups):
            if i == j or np.any(low[i] < low[j]) or np.any(high[i] > high[j]):
                continue  # The whole shell cannot be inside this boundary.
            point = triangles[group[0]][0]
            if _inside(point, boundary, triangles, end, budget) != (j == outer):
                raise CavityRefusal(NESTING)
    voids = [-v / (6 * UNIT**3) for v in volumes if v < 0]
    heights = [float((low[i, 2] + high[i, 2]) / 2 - low[outer, 2])
               for i in range(count) if i != outer]
    return groups[outer], voids, heights, sum(volumes) / (6 * UNIT**3)


def fill_sealed(source, output):
    end = monotonic() + TIME_LIMIT
    if source.suffix.lower() != ".stl" or not 134 <= source.stat().st_size <= 84 + 50 * MAX_FACES:
        raise CavityRefusal("Use a binary STL with at most 250,000 triangles")
    raw = source.read_bytes()
    faces = int.from_bytes(raw[80:84], "little")
    if len(raw) != 84 + 50 * faces or not 1 <= faces <= MAX_FACES:
        raise CavityRefusal("Use a binary STL with at most 250,000 triangles")
    mesh, digest = load_saved_stl(source)
    coordinates = np.ndarray((faces, 3, 3), dtype="<f4", buffer=raw, offset=96, strides=(50, 12, 4))
    if np.max(np.abs(coordinates)) > 10_000:
        raise CavityRefusal("Move the model within 10,000 mm of the origin")
    if digest != sha256(raw).hexdigest() or not np.array_equal(coordinates, mesh.triangles):
        raise CavityRefusal("Couldn’t preserve the original coordinates")
    if (not mesh.is_watertight or not mesh.is_winding_consistent or _singular_vertices(mesh)
            or not mesh.nondegenerate_faces().all()):
        raise CavityRefusal("The source needs closed surfaces without point contacts")
    labels, count = component_labels(mesh)
    if not 2 <= count <= MAX_GROUPS:
        raise CavityRefusal("This option needs two to eight closed surfaces")
    keep, voids, heights, before = _verify_groups(mesh, labels, count, end)
    records = np.frombuffer(raw, dtype="V50", offset=84)
    saved = raw[:80] + len(keep).to_bytes(4, "little") + records[keep].tobytes()
    output.write_bytes(saved)
    result, result_digest = load_saved_stl(output)
    if (sha256(saved).hexdigest() != result_digest or not np.array_equal(result.triangles, coordinates[keep])
            or not np.isclose(result.volume, before + sum(voids), rtol=1e-8, atol=0)):
        raise CavityRefusal("Couldn’t preserve the entire outside surface")
    _deadline(end)
    return mesh, result, dict(source_sha256=digest, result_sha256=result_digest,
                              voids_mm3=voids, heights_mm=heights, before_mm3=before, after_mm3=before + sum(voids))
