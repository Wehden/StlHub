"""Explicit mesh operations; cavity filling is opt-in and previewed separately."""

from pathlib import Path
import json
import numpy as np
import trimesh
from .condition import load_mesh, _mend, count_components
from .quality import assess
from .solidify import make_solid, RebuildRefusal
from .cavities import CavityRefusal, fill_sealed

PASSES = {"light": 10, "medium": 30, "strong": 80}


class SurfaceRefusal(ValueError):
    """Known output topology problems safe to report to the caller."""


def small_holes(mesh):
    import networkx as nx

    edges, counts = np.unique(mesh.edges_sorted, axis=0, return_counts=True)
    graph = nx.Graph()
    graph.add_edges_from(edges[counts == 1].tolist())
    vertices, faces = mesh.vertices.tolist(), []
    for component in nx.connected_components(graph):
        sub = graph.subgraph(component)
        if set(dict(sub.degree()).values()) != {2}:
            continue
        cycle = nx.cycle_basis(sub)[0]
        points = mesh.vertices[cycle]
        if len(cycle) > 64 or np.linalg.norm(np.ptp(points, axis=0)) > 0.5:
            continue
        if (
            len(points) > 3
            and np.linalg.svd(points - points.mean(axis=0), compute_uv=False)[-1] > 0.05
        ):
            continue
        center = len(vertices)
        vertices.append(points.mean(axis=0).tolist())
        faces.extend([[a, b, center] for a, b in zip(cycle, cycle[1:] + cycle[:1])])
    if not faces:
        return mesh, 0
    result = trimesh.Trimesh(
        vertices=vertices, faces=np.vstack([mesh.faces, faces]), process=False
    )
    result.fix_normals(multibody=True)
    return result, len(faces)


def distances(source, target):
    ids = np.linspace(
        0, len(source.vertices) - 1, min(4096, len(source.vertices)), dtype=int
    )
    chunks = []
    for points in np.array_split(source.vertices[ids], max(1, len(ids) // 128)):
        chunks.extend(trimesh.proximity.closest_point(target, points)[1].tolist())
    return np.asarray(chunks)


def _resize(original, output_path, target):
    # Scale around the STL origin, preserving relative spacing and orientation.
    before = original.extents
    if not np.isfinite(before).all() or max(before) <= 0:
        raise ValueError("Cannot resize a mesh without finite positive extent")
    factor = float(target / max(before))
    scaled = original.vertices * factor
    if not np.isfinite(scaled).all() or np.abs(scaled).max() > np.finfo(np.float32).max:
        raise ValueError("Resized coordinates exceed STL precision")
    candidate = original.copy()
    candidate.vertices = scaled
    candidate.export(output_path)

    # Binary STL stores float32 coordinates. Check the exact bytes to be saved,
    # including vertex welding on reimport, rather than trusting float64 bounds.
    result = load_mesh(output_path)
    if (not np.array_equal(result.faces, original.faces)
            or result.vertices.shape != original.vertices.shape
            or not np.isfinite(result.vertices).all()
            or not np.allclose(result.extents, before * factor, rtol=1e-5, atol=0)):
        raise ValueError("STL precision changed the resized topology or dimensions")
    residual = np.linalg.norm(result.vertices - scaled, axis=1)
    if residual.max() > target * 1e-5:
        raise ValueError("Resized vertices exceed STL precision")
    # Reject collapsed or flipped facets even if overall dimensions survived.
    for start in range(0, len(original.faces), 16384):
        faces = original.faces[start:start + 16384]
        edges = []
        for vertices in (scaled, result.vertices):
            a, b, c = vertices[faces].transpose(1, 0, 2)
            edges.append(np.cross(b - a, c - a))
        if np.any(np.einsum("ij,ij->i", *edges) <= 0):
            raise ValueError("Resize would retain or create a degenerate or flipped triangle")
    return result, residual, {
        "before_mm": before.tolist(),
        "after_mm": result.extents.tolist(),
        "factor": factor,
        "target_longest_mm": target,
    }


def _fill_cavities(source, output):
    original, result, cavities = fill_sealed(source, output)
    quality = assess(result)
    screen = quality["thin_region_screen"]
    if (not result.is_volume or quality["surface_components"] != 1 or
            quality["singular_vertices"] != 0 or quality["degenerate_faces"] or
            not screen or screen["hits"] != screen["samples"] or
            screen["below_screening_distance"] > screen["samples"] / 4):
        raise CavityRefusal("Couldn’t verify the remaining surface and walls")
    quality["unchecked"] = ["wall thickness", "slicer result", "supports and stability"]
    # Keep the exact selected bytes as the comparison baseline.
    (output.parent / "baseline.stl").write_bytes(source.read_bytes())
    return dict(
        operation="cavities", quality=quality, cavities=cavities,
        rotation=None, strength=None, watertight=True, input_watertight=True,
        faces_in=len(original.faces), faces_out=len(result.faces),
        p95_displacement_mm=0, max_displacement_mm=0,
        displacement_measure="unchanged exterior triangle records, excluding removed surfaces",
        volume_change_pct=100 * sum(cavities["voids_mm3"]) / cavities["before_mm3"],
        material_change=True, can_save=True,
        details=["Kept the original outside surface and filled all sealed spaces."],
        warnings=["Inspect the filled spaces and sliced layers before printing.", *quality["warnings"]],
    )


def operate(input_path: Path, output_path: Path, operation: str, strength="medium",
            rotation=None, target_longest_mm=None):
    if operation == "cavities":
        if rotation is not None or target_longest_mm is not None or strength != "medium":
            raise CavityRefusal("Use the saved STL without another operation")
        return _fill_cavities(input_path, output_path)
    if operation not in {"repair", "smooth", "orient", "solidify", "resize", "thicken"} or strength not in PASSES:
        raise ValueError("Unknown operation or strength")
    if operation == "resize":
        if input_path.suffix.lower() != ".stl" or rotation is not None:
            raise ValueError("Resize requires the saved STL without rotation")
        if type(target_longest_mm) not in (int, float) or not 1 <= target_longest_mm <= 2000:
            raise ValueError("Specify a longest side between 1 and 2000 mm")
    elif target_longest_mm is not None:
        raise ValueError("A target size is only valid for resize")
    if operation == "thicken" and (input_path.suffix.lower() != ".stl" or rotation is not None):
        raise ValueError("Thickening requires the saved STL without rotation")
    if input_path.suffix.lower() == ".stl":
        from .inspection import load_saved_stl
        original, _ = load_saved_stl(input_path)
    else:
        original = load_mesh(input_path)
    if len(original.faces) > 1_000_000:
        raise ValueError("Mesh exceeds one million faces")
    if input_path.suffix == ".glb":
        original.apply_scale(60.0 / max(original.extents))
    original.remove_unreferenced_vertices()
    details = []
    warnings = []
    if operation == "resize":
        result, displacement, resize = _resize(original, output_path, target_longest_mm)
        warnings.append("Uniform resizing changes walls, openings and clearances together. Check scale, fit and sliced layers before printing.")
    else:
        result = original.copy()
    if operation == "orient":
        if not isinstance(rotation, dict) or rotation.get("axis") not in ("x", "y", "z") or rotation.get("degrees") not in (-90, 90, 180):
            raise ValueError("Specify an axis and a quarter or half turn")
        axis = np.eye(3)[("x", "y", "z").index(rotation["axis"])]
        result.apply_transform(trimesh.transformations.rotation_matrix(np.deg2rad(rotation["degrees"]), axis))
        result.apply_translation([0, 0, -result.bounds[0, 2]])
        displacement = np.zeros(len(result.vertices))
        details.append(f"Rotated {rotation['degrees']} degrees around {rotation['axis'].upper()}. Placed the lowest point at Z=0.")
    elif operation == "smooth":
        edges, counts = np.unique(result.edges_sorted, axis=0, return_counts=True)
        sharp = result.face_adjacency_edges[
            result.face_adjacency_angles > np.deg2rad(45)
        ]
        pinned = np.unique(np.concatenate([edges[counts != 2].ravel(), sharp.ravel()]))
        lap = trimesh.smoothing.laplacian_calculation(result, pinned_vertices=pinned)
        trimesh.smoothing.filter_taubin(
            result,
            lamb=0.5,
            nu=0.53,
            iterations=PASSES[strength],
            laplacian_operator=lap,
        )
        restored = set()
        for _ in range(100):
            reversed_faces = (
                np.einsum("ij,ij->i", original.face_normals, result.face_normals) < 0
            )
            if not reversed_faces.any():
                break
            ids = np.unique(result.faces[reversed_faces])
            restored.update(ids.tolist())
            vertices = result.vertices.copy()
            vertices[ids] = original.vertices[ids]
            result.vertices = vertices
        else:
            raise ValueError("Smoothing could not avoid triangle turnover")
        details.append(
            f"Taubin {PASSES[strength]} passes; {len(pinned)} protected vertices; {len(restored)} restored to prevent turnover"
        )
        displacement = np.linalg.norm(result.vertices - original.vertices, axis=1)
    elif operation == "thicken":
        from .thicken import thicken, ThicknessRefusal
        result, offset = thicken(original, output_path)
        displacement = np.concatenate([distances(original, result), distances(result, original)])
        details.append("Applied a 0.45 mm offset on a 0.15 mm grid with a smoothed boundary.")
        if offset["restored_core_cells"] or offset["removed_pinhole_cells"]:
            details.append(f"Solid core cells retained · {offset['restored_core_cells']}. "
                           f"Enclosed pinhole cells filled · {offset['removed_pinhole_cells']}.")
        warnings.append("Openings can close and nearby details can fuse. Check fit and sliced layers.")
    elif operation == "solidify":
        result, solid_details = make_solid(original)
        details.extend(solid_details)
        displacement = np.concatenate([distances(original, result), distances(result, original)])
        warnings.append("Cavities are intentionally filled. Small gaps may be bridged and fine surface detail changed. Inspect the preview and sliced toolpaths before printing.")
    elif operation == "repair":
        if not (result.is_watertight and result.is_winding_consistent):
            result.update_faces(result.unique_faces())
            result.update_faces(result.nondegenerate_faces())
            result.remove_unreferenced_vertices()
            result.fix_normals(multibody=True)
            result.fill_holes()
            result, caps = small_holes(result)
            details.append(
                f"Cleaned duplicate/degenerate faces and normals; {caps} small-hole cap triangles"
            )
            if not result.is_watertight:
                candidate, detail = _mend(original)
                details.append(f"MeshFix: {detail}")
                if candidate is not None:
                    candidate.merge_vertices(merge_tex=True, merge_norm=True)
                    candidate, caps = small_holes(candidate)
                    details.append(f"Closed {caps} remaining small-hole cap triangles")
                    if candidate.is_watertight:
                        result = candidate
        displacement = np.concatenate(
            [distances(original, result), distances(result, original)]
        )
        if not result.is_watertight:
            warnings.append(
                "Repair could not close this mesh without rebuilding the surface. No voxel fallback was used."
            )
    if operation == "repair" and (not result.is_winding_consistent or count_components(result) == 1):
        result.fix_normals(multibody=True)
    if not np.isfinite(result.vertices).all():
        raise ValueError("Non-finite coordinates")
    if len(result.faces) > 1_000_000:
        raise ValueError("Edited mesh exceeds one million faces")
    if operation not in {"resize", "thicken"}:
        # STL stores float32 triangle corners. Re-welding the bytes may join
        # previously separate vertices. Assess exactly what would be saved.
        result.export(output_path)
        result = load_mesh(output_path)
        if not np.isfinite(result.vertices).all():
            raise ValueError("Non-finite STL coordinates")
    if not result.is_winding_consistent:
        warnings.append("Result has inconsistent face winding.")
    p95, maximum = float(np.percentile(displacement, 95)), float(displacement.max())
    material = operation != "resize" and (p95 > 0.15 or maximum > 0.5)
    if material:
        warnings.append(
            "Surface change exceeds the fidelity threshold (0.15 mm at 95% or 0.5 mm maximum). "
            + ("Repair rejected; original retained." if operation == "repair" else "Inspect before saving.")
        )
    if not result.is_watertight:
        warnings.append("Result is not watertight. Resizing does not repair topology."
                        if operation == "resize" else
                        "Result is not watertight; orientation and smoothing do not repair topology.")
    quality = assess(result)
    contacts = quality["singular_vertices"]
    checked = type(contacts) is int and contacts == 0 and not quality["degenerate_faces"]
    if operation in {"solidify", "thicken"}:
        if (not checked or quality["surface_components"] != 1
                or not result.is_volume):
            raise SurfaceRefusal("Could not verify one closed surface without point contacts")
        screen = quality["thin_region_screen"]
        if (screen is None or screen["hits"] != screen["samples"]
                or screen["below_screening_distance"] > screen["samples"] / 4):
            if operation == "thicken":
                raise ThicknessRefusal("Thicker walls still failed the thin-region screen")
            raise RebuildRefusal("Couldn’t rule out widespread thin regions after filling")
    warnings.extend(quality["warnings"])
    warnings.append("Watertightness alone does not establish printability. Unchecked: " + ", ".join(quality["unchecked"]) + ".")
    if operation == "solidify" and (p95 > 0.5 or maximum > 1.5):
        raise RebuildRefusal("Rebuilding would change the shape too much. Check a cross-section before trying another edit")
    if operation == "thicken" and (not np.isfinite(displacement).all() or p95 > 0.75 or maximum > 1.5):
        raise ThicknessRefusal("Thickening would change the shape too much")
    report = dict(
        quality=quality,
        operation=operation,
        rotation=rotation if operation == "orient" else None,
        strength=strength if operation == "smooth" else None,
        input_watertight=bool(original.is_watertight),
        watertight=bool(result.is_watertight),
        faces_in=len(original.faces),
        faces_out=len(result.faces),
        p95_displacement_mm=p95,
        max_displacement_mm=maximum,
        displacement_measure=(
            "corresponding vertices"
            if operation == "smooth"
            else "STL rounding after uniform scaling" if operation == "resize"
            else "rigid transform; no deformation" if operation == "orient"
            else "bidirectional sampled vertex-to-surface (up to 4096 each way)"
        ),
        volume_change_pct=(
            float((result.volume / original.volume - 1) * 100)
            if original.is_watertight
            and abs(original.volume) > 1e-10
            and result.is_watertight
            else None
        ),
        material_change=material or operation in {"solidify", "resize", "thicken"},
        details=details,
        warnings=warnings,
        can_save=operation in {"smooth", "orient", "solidify", "resize", "thicken"}
        or bool(result.is_volume and checked and not material),
    )
    original.export(output_path.parent / "baseline.stl")
    if operation == "resize":
        report["resize"] = resize
    elif operation == "thicken":
        report["thicken"] = offset
    return report


if __name__ == "__main__":
    import sys, resource

    resource.setrlimit(resource.RLIMIT_DATA, (4 * 2**30, 4 * 2**30))
    report = Path(sys.argv[3])
    try:
        if sys.argv[4] == "inspect":
            from .inspection import inspect_stl
            result = inspect_stl(Path(sys.argv[1]))
        else:
            result = operate(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[4], sys.argv[5],
                             json.loads(sys.argv[6]) if len(sys.argv) > 6 else None,
                             json.loads(sys.argv[7]) if len(sys.argv) > 7 else None)
    except ValueError as error:
        # Only forward deliberate refusal reasons, never parser paths or raw errors.
        if isinstance(error, (SurfaceRefusal, CavityRefusal, RebuildRefusal)):
            report.with_suffix(".refusal").write_text(str(error))
        elif sys.argv[4] == "thicken":
            from .thicken import ThicknessRefusal
            if isinstance(error, ThicknessRefusal):
                report.with_suffix(".refusal").write_text(str(error))
        raise
    report.write_text(json.dumps(result, allow_nan=sys.argv[4] != "inspect"))
