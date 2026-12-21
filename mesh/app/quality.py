"""Non-destructive topology screening, not a printability certificate."""
import numpy as np
import trimesh
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components


def _singular_vertices(mesh):
    """Count welded vertices with more than one ring of incident faces.

    Only valid on a closed consistently wound triangle mesh. At every corner
    cross the preceding edge to its twin. The next corner starts at the same
    vertex. A connected fan is one cycle of this permutation, even if a vertex
    has very high valence. Distinct cycles at one vertex are point contacts.
    """
    corners = np.asarray(mesh.faces).ravel()
    n = len(corners)
    if not n or n > 6_000_000 or len(mesh.vertices) > 6_000_000:
        raise ValueError("Vertex inspection limit exceeded")
    if (corners.min() < 0 or corners.max() >= len(mesh.vertices)
            or not np.isfinite(mesh.vertices).all()):
        raise ValueError("Invalid vertex data")
    pairs = trimesh.grouping.group_rows(mesh.edges_sorted, require_count=2).astype(np.int32)
    if len(pairs) * 2 != n:
        raise ValueError("Unpaired triangle edges")
    twin = np.full(n, -1, np.int32)
    twin[pairs[:, 0]] = pairs[:, 1]
    twin[pairs[:, 1]] = pairs[:, 0]
    del pairs
    if twin.min() < 0:
        raise ValueError("Incomplete edge pairing")
    following = twin.reshape(-1, 3)[:, [2, 0, 1]].ravel()
    del twin
    if not np.array_equal(corners[following], corners) or np.any(mesh.edges[:, 0] == mesh.edges[:, 1]):
        raise ValueError("Inconsistent or collapsed edges")
    graph = csr_matrix((np.ones(n, np.int8), following, np.arange(n + 1, dtype=np.int32)),
                       shape=(n, n))
    _, labels = connected_components(graph, directed=False)
    del graph, following
    # Any incident label is a sufficient representative. Ignore unused vertices.
    representative = np.full(len(mesh.vertices), -1, dtype=np.int32)
    representative[corners] = labels
    return int(len(np.unique(corners[representative[corners] != labels])))


def _surface_examples(mesh, labels, count, usable):
    """Representative source facet ordinals, never a loose-part classification."""
    if not 2 <= count <= 65_536:
        return []
    sizes = np.bincount(labels, minlength=count)
    area = np.zeros(count)
    maximum = np.zeros(count)
    first = np.full(count, len(labels), dtype=np.int32)
    representative = first.copy()
    # Keep allocation proportional to the group count and a bounded block.
    # load_saved_stl preserves facet order through vertex welding.
    for start in range(0, len(labels), 8192):
        block = slice(start, start + 8192)
        ids = labels[block]
        triangles = mesh.vertices[mesh.faces[block]]
        a, b, c = triangles.transpose(1, 0, 2)
        weights = np.linalg.norm(np.cross(b - a, c - a), axis=1)
        if not np.isfinite(weights).all():
            return []
        weights[~usable[block]] = 0
        indices = np.arange(start, start + len(ids), dtype=np.int32)
        np.minimum.at(first, ids, indices)
        np.add.at(area, ids, weights)
        improved = weights > maximum[ids]
        np.maximum.at(maximum, ids, weights)
        best = improved & (weights == maximum[ids])
        # Replace the old maximum only on strict improvement. Select the
        # earliest ordinal among equal maxima, including across blocks.
        representative[ids[best]] = len(labels)
        np.minimum.at(representative, ids[best], indices[best])
    order = np.lexsort((first, -area))
    groups = order[area[order] > 0][:3].tolist()
    if len(groups) > 1:
        groups[0], groups[1] = groups[1], groups[0]
    return [dict(face=int(representative[k]), faces=int(sizes[k])) for k in groups]


def assess(mesh, *, locate=False):
    # Use labels rather than split(), which may fill holes as a side effect.
    from .condition import component_labels

    labels, count = component_labels(mesh)
    usable = mesh.nondegenerate_faces()
    degenerate = int(np.count_nonzero(~usable))
    examples = []
    if locate:
        try:
            examples = _surface_examples(mesh, labels, count, usable)
        except (ArithmeticError, MemoryError):
            pass  # Locations are optional. Keep the topology findings.
    del labels, usable
    _, uses = np.unique(mesh.edges_sorted, axis=0, return_counts=True)
    boundary = int(np.count_nonzero(uses == 1))
    nonmanifold = int(np.count_nonzero(uses > 2))
    warnings = []
    if degenerate:
        warnings.append(f"Collapsed triangles detected ({degenerate}). Check for missing surface detail.")
    if boundary or nonmanifold:
        warnings.append(f"Topology defects: {boundary} boundary edges and {nonmanifold} non-manifold edges.")
    if not mesh.is_winding_consistent:
        warnings.append("Face winding is inconsistent.")
    if count != 1:
        warnings.append(f"{count} face-connected surface components; a single solid has not been established. On a closed mesh these may be separate parts, cavities, or overlapping shells; non-manifold edges can also split face adjacency. Do not automatically fill or union them.")
    if mesh.is_watertight and float(mesh.volume) <= 0:
        warnings.append("Closed surface has non-positive signed volume; solid orientation needs review.")
    singular = None
    thickness = None
    if mesh.is_watertight and mesh.is_winding_consistent and len(mesh.faces):
        try:
            count_at_points = _singular_vertices(mesh)
            if type(count_at_points) is not int or count_at_points < 0:
                raise ValueError("Invalid point contact count")
            singular = count_at_points
        except (ArithmeticError, TypeError, ValueError, IndexError, MemoryError, RuntimeError):
            warnings.append("Point contacts could not be checked.")
        if singular:
            warnings.append(f"Point contacts detected ({singular}). Inspect these connections in the slicer.")
        # Rays miss small features and are ambiguous on intersecting surfaces.
        try:
            points, face_ids = trimesh.sample.sample_surface(mesh, 256, seed=17)
            values = []
            for start in range(0, len(points), 32):
                values.extend(trimesh.proximity.thickness(
                    mesh, points[start:start + 32],
                    normals=mesh.face_normals[face_ids[start:start + 32]], method="ray",
                ))
            values = np.asarray(values)
            valid = values[np.isfinite(values)]
            thin = int(np.count_nonzero(valid < 0.4))
            thickness = {
                "method": "area-weighted inward normal first-hit rays",
                "samples": len(values), "hits": len(valid),
                "screening_distance_mm": 0.4, "below_screening_distance": thin,
                "p05_mm": float(np.percentile(valid, 5)) if len(valid) else None,
                "median_mm": float(np.median(valid)) if len(valid) else None,
            }
            if thin:
                warnings.append(f"Thin-region warning: {thin}/{len(values)} sampled rays hit another surface within 0.4 mm. Compare with your printer's line width and inspect sliced toolpaths. This is a screening distance, not a certified wall-thickness limit.")
            if len(valid) != len(values):
                warnings.append("Some thickness rays missed a second surface; thin-region screening is incomplete.")
        except Exception:
            warnings.append("Thin-region screening could not complete; wall thickness is unverified.")
    return {
        "thin_region_screen": thickness,
        "status": "needs_review" if warnings else "basic_topology_passed",
        "singular_vertices": singular,
        "degenerate_faces": degenerate,
        "boundary_edges": boundary,
        "nonmanifold_edges": nonmanifold,
        "surface_components": int(count),
        **({"surface_examples": examples} if examples else {}),
        "warnings": warnings,
        "unchecked": ["self-intersections", "wall thickness", "shell containment and overlap", "slicer result", "supports and stability"],
    }
