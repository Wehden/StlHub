"""Explicit two-sided offset for a thin, connected STL. Never used during repair."""
import math

import manifold3d
import numpy as np
from scipy import ndimage
from skimage.measure import marching_cubes
import trimesh

from .condition import count_components, load_mesh
from .quality import assess
from .solidify import _triangle_batches

PITCH = 0.15
RADIUS = 3
MAX_CELLS = 64_000_000
MAX_CROSSINGS = 1_600_000
MAX_LEAVES = 128_000_000
MAX_REGIONS = 4096
SIGMA = 1.2


class ThicknessRefusal(ValueError):
    """A fixed, user-facing reason for declining to generate a preview."""


def _raster(source):
    # Position locally to keep integer indices bounded even for translated STLs.
    base = source.bounds[0] - (RADIUS + 2) * PITCH
    shape = tuple(math.ceil(float(dim) / PITCH) + 2 * (RADIUS + 2) + 1 for dim in source.extents)
    if math.prod(shape) > MAX_CELLS:
        raise ThicknessRefusal("Shell exceeds the 0.15 mm grid budget. A coarser grid could erase detail")
    # Long, thin input faces can fit the grid while exceeding the work budget.
    longest = source.edges_unique_length[source.edges_unique_inverse].reshape(-1, 3).max(axis=1)
    levels = np.ceil(np.log2(np.maximum(longest / (PITCH / 2), 1)))
    if np.sum(4.0 ** levels) > MAX_LEAVES:
        raise ThicknessRefusal("Shell exceeds the subdivision budget")
    grid = np.zeros(shape, dtype=bool)

    def mark(vertices):
        indices = np.rint((vertices.reshape(-1, 3) - base) / PITCH).astype(np.int64)
        grid[tuple(indices.T)] = True

    # Every child edge is half a parent edge. Reuse the bounded subdivision
    # batches, marking midpoints once without allocating voxel objects per face.
    for triangles in _triangle_batches(source.triangles, PITCH):
        mark(triangles)
        while len(triangles):
            edges = triangles - np.roll(triangles, 1, axis=1)
            long = np.max(np.sum(edges * edges, axis=2), axis=1) > (PITCH / 2) ** 2
            if not long.any():
                break
            a, b, c = triangles[long].transpose(1, 0, 2)
            ab, bc, ca = (a+b)/2, (b+c)/2, (c+a)/2
            mark(np.stack([ab, bc, ca]))
            triangles = np.array([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]])
            triangles = triangles.transpose(0, 2, 1, 3).reshape(-1, 3, 3)
    return grid, base


def _expand(grid):
    x, y, z = np.ogrid[-RADIUS:RADIUS+1, -RADIUS:RADIUS+1, -RADIUS:RADIUS+1]
    return ndimage.binary_dilation(grid, structure=x*x+y*y+z*z <= RADIUS**2)


def _regions(empty):
    labels, count = ndimage.label(empty)
    if count > MAX_REGIONS or labels[0, 0, 0] == 0:
        raise ThicknessRefusal("Ambiguous offset regions")
    return labels, count, labels[0, 0, 0]


def _restore_cores(expanded, base, source, required):
    # Dilation of just the surface can leave voids in thicker solid features.
    # The expanded band separates empty regions from the original boundary.
    # Only restore regions whose witnesses agree they were source material.
    labels, count, outside = _regions(~expanded)
    if count == 1:
        return np.empty((0, 3)), 0
    body = manifold3d.Manifold(manifold3d.Mesh(
        source.vertices.astype("f"), source.faces.astype("I")))
    if body.status() != manifold3d.Error.NoError or not hasattr(body, "winding_number"):
        raise ThicknessRefusal("Cannot distinguish existing material from cavities")

    # Collect first, middle and last witnesses without materializing all
    # voxel coordinates or an int64 copy of the full label volume.
    flat = labels.ravel()
    step = 1_000_000
    sizes = np.zeros(count + 1, dtype=np.int64)
    for start in range(0, flat.size, step):
        sizes += np.bincount(flat[start:start+step], minlength=count + 1)
    targets = np.stack([np.zeros_like(sizes), sizes // 2, sizes - 1], axis=1)
    positions = np.zeros_like(targets)
    for start in range(0, flat.size, step):
        block = flat[start:start+step]
        counts = np.bincount(block, minlength=count + 1)
        ids, columns = np.where((targets >= 0) & (targets < counts[:, None]))
        keep = (ids != 0) & (ids != outside)
        ids, columns = ids[keep], columns[keep]
        if len(ids):
            order = np.argsort(block, kind="stable")
            first = np.cumsum(counts) - counts
            positions[ids, columns] = start + order[first[ids] + targets[ids, columns]]
        targets -= counts[:, None]
    ids = np.delete(np.arange(1, count + 1), outside - 1)
    points = np.stack(np.unravel_index(positions[ids].ravel(), labels.shape), axis=1)
    winding = np.asarray(body.winding_number(points * PITCH + base)).reshape(-1, 3)
    if not np.all((winding == 0).all(axis=1) | (winding == 1).all(axis=1)):
        raise ThicknessRefusal("Ambiguous material around enclosed regions")
    restore = np.zeros(count + 1, dtype=bool)
    restore[ids] = winding[:, 0]
    mask = restore[labels]
    expanded[mask] = True
    required[mask] = True
    retained = points.reshape(-1, 3, 3)[restore[ids]].reshape(-1, 3) * PITCH + base
    return retained, int(sizes[restore].sum())


def _field(expanded):
    # Filter before simplification so long triangles never pull corners.
    field = ndimage.gaussian_filter(expanded, SIGMA, output=np.float32, mode="constant", truncate=3)
    labels, count, outside = _regions(field < 0.5)
    pinholes = 0
    if count > 1:
        sizes = np.zeros(count + 1, dtype=np.int64)
        for block in np.array_split(labels.ravel(), 64):
            sizes += np.bincount(block, minlength=count + 1)
        sizes[[0, outside]] = 0
        if sizes.max() > 8 or sizes.sum() > 64:
            raise ThicknessRefusal("Thickening would seal a cavity")
        pinholes = int(sizes.sum())
        field[(sizes > 0)[labels]] = 0.51
    return field, pinholes


def _surface(field, base):
    grid = field >= 0.5
    crossings = sum(np.count_nonzero(np.diff(grid, axis=i)) for i in range(3))
    if not 0 < crossings <= MAX_CROSSINGS:
        raise ThicknessRefusal("Offset surface exceeds the reconstruction budget. Try a simpler model")
    if any(np.take(grid, [0, -1], axis=i).any() for i in range(3)):
        raise ThicknessRefusal("Offset touches the grid boundary")
    del grid
    np.subtract(1.0, field, out=field)
    vertices, faces, normals, values = marching_cubes(field, 0.5)
    del normals, values
    if len(faces) > 3_300_000:
        raise ThicknessRefusal("Offset exceeds the intermediate triangle limit")
    body = manifold3d.Manifold(manifold3d.Mesh(vertices.astype('f'), faces.astype('I')))
    del vertices, faces
    if body.status() != manifold3d.Error.NoError:
        raise ThicknessRefusal("Invalid offset geometry")
    # Collapse almost coplanar faces in grid coordinates, before scaling to mm.
    reduced = body.simplify(0.10)
    if reduced.status() != manifold3d.Error.NoError or not 0 < reduced.num_tri() <= 1_000_000:
        raise ThicknessRefusal("Could not simplify the offset within the triangle budget")
    if body.genus() != reduced.genus():
        raise ThicknessRefusal("Simplification changed the offset topology")
    mesh = reduced.to_mesh()
    return trimesh.Trimesh(vertices=mesh.vert_properties[:, :3].astype(float) * PITCH + base,
                           faces=mesh.tri_verts, process=False), body.genus()


def thicken(source, output):
    if (not len(source.faces) or not np.isfinite(source.vertices).all()
            or not source.is_volume or count_components(source) != 1
            or source.area <= 0 or 2 * source.volume / source.area >= 0.4):
        raise ThicknessRefusal("Requires a single thin closed surface. Check the saved version for open edges or separate shells")
    quality = assess(source)
    if quality["degenerate_faces"]:
        raise ThicknessRefusal("The saved surface contains collapsed triangles")
    if type(quality["singular_vertices"]) is not int:
        raise ThicknessRefusal("Could not check point contacts on the saved surface")
    if quality["singular_vertices"]:
        raise ThicknessRefusal("Some surfaces only touch at a point. Check these connections before thickening")
    screen = quality["thin_region_screen"]
    if (not screen or screen["hits"] != screen["samples"]
            or screen["below_screening_distance"] < 0.75 * screen["samples"]):
        raise ThicknessRefusal("Thin-shell screen did not confirm widespread thin regions")
    grid, base = _raster(source)
    expanded = _expand(grid)
    witnesses, core_cells = _restore_cores(expanded, base, source, grid)
    field, pinhole_cells = _field(expanded)
    del expanded
    if np.any(grid & (field <= 0.5)):
        raise ThicknessRefusal("Filtering lost original material")
    del grid
    candidate, genus = _surface(field, base)
    del field
    before = 1 - int(source.euler_number) // 2
    if source.euler_number % 2 or genus < 0 or genus > before:
        raise ThicknessRefusal("Offset would introduce additional tunnels")
    candidate.export(output)
    del candidate
    result = load_mesh(output)
    if (not result.is_volume or count_components(result) != 1
            or not result.nondegenerate_faces().all()
            or result.euler_number != 2 - 2 * genus
            or result.volume <= source.volume
            or np.max(np.abs(result.bounds - source.bounds)) > 0.7):
        raise ThicknessRefusal("Thickness preview failed geometry checks")
    if len(witnesses):
        body = manifold3d.Manifold(manifold3d.Mesh(
            result.vertices.astype("f"), result.faces.astype("I")))
        if (body.status() != manifold3d.Error.NoError
                or not np.all(np.asarray(body.winding_number(witnesses)) == 1)):
            raise ThicknessRefusal("Serialized STL lost original core material")
    return result, dict(restored_core_cells=core_cells, removed_pinhole_cells=pinhole_cells,
                        before_mm=source.extents.tolist(), after_mm=result.extents.tolist(),
                        genus_before=before, genus_after=genus,
                        pitch_mm=PITCH, offset_mm=round(PITCH * RADIUS, 3))
