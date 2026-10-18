"""Non-destructive topology screening, not a printability certificate."""
import numpy as np
import trimesh


def assess(mesh):
    # Use labels rather than split(), which may fill holes as a side effect.
    from .condition import component_labels

    _, count = component_labels(mesh)
    _, uses = np.unique(mesh.edges_sorted, axis=0, return_counts=True)
    boundary = int(np.count_nonzero(uses == 1))
    nonmanifold = int(np.count_nonzero(uses > 2))
    warnings = []
    if boundary or nonmanifold:
        warnings.append(f"Topology defects: {boundary} boundary edges and {nonmanifold} non-manifold edges.")
    if not mesh.is_winding_consistent:
        warnings.append("Face winding is inconsistent.")
    if count != 1:
        warnings.append(f"{count} face-connected surface components; a single solid has not been established. On a closed mesh these may be separate parts, cavities, or overlapping shells; non-manifold edges can also split face adjacency. Do not automatically fill or union them.")
    if mesh.is_watertight and float(mesh.volume) <= 0:
        warnings.append("Closed surface has non-positive signed volume; solid orientation needs review.")
    # A bounded, reproducible warning screen, not a minimum-wall guarantee.
    # Rays miss small features and are ambiguous on intersecting surfaces.
    thickness = None
    if mesh.is_watertight and mesh.is_winding_consistent and len(mesh.faces):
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
        "boundary_edges": boundary,
        "nonmanifold_edges": nonmanifold,
        "surface_components": int(count),
        "warnings": warnings,
        "unchecked": ["self-intersections", "wall thickness", "shell containment and overlap", "slicer result", "supports and stability"],
    }
