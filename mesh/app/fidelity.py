"""Bounded, bidirectional fidelity checks for automatic STL publication."""
import time

import numpy as np
from scipy.spatial import cKDTree
import trimesh


class Refusal(ValueError):
    """A candidate failed or exhausted a check. Keep the original surface."""


MAX_DRIFT_MM = 0.5
P95_MM = 0.15
MAX_PAIRS = 2_000_000
MAX_AREA_CHANGE = 0.01
MAX_CHANGED_FACES = 8192


def check_time(deadline):
    if time.monotonic() >= deadline:
        raise Refusal("automatic repair exceeded its time budget")


def _face_keys(faces):
    # Index triples, independent of winding or vertex order.
    return np.sort(faces.astype(np.int64, order="C", copy=False), axis=1).view("V24").ravel()


def _changed(source, candidate, preserve_winding):
    # MeshFix can perturb *every* coordinate slightly. A triangle whose
    # three corners still correspond within 0.0001 mm also has that bound
    # throughout its interior by barycentric interpolation.
    distance, mapped = cKDTree(candidate.vertices).query(source.vertices)
    mapped[distance > 0.0001] = -1
    # Only the first match is consumed. Every additional copy, including
    # an omitted opposite pair, remains subject to the explicit screen.
    _, left, right = np.intersect1d(_face_keys(mapped[source.faces]), _face_keys(candidate.faces),
                                    return_indices=True)
    if preserve_winding:
        if not len(left) or np.any(np.einsum("ij,ij->i", source.face_normals[left],
                                             candidate.face_normals[right]) <= 0):
            raise Refusal("could not preserve winding on an assembly surface")
    changed = []
    for mesh, matching in ((source, left), (candidate, right)):
        mask = np.ones(len(mesh.faces), dtype=bool)
        mask[matching] = False
        if mask.sum() > MAX_CHANGED_FACES:
            raise Refusal("too many changed faces to verify")
        triangles = mesh.triangles[mask]
        changed.append(np.vstack((triangles.reshape(-1, 3), triangles.mean(axis=1))))
    return changed


def _sample(source):
    """Include feature vertices and face interiors, even on coarse triangles."""
    ids = np.linspace(0, len(source.vertices) - 1, min(2048, len(source.vertices)), dtype=int)
    points, _ = trimesh.sample.sample_surface(source, 2048, seed=17)
    return np.vstack((source.vertices[ids], points))


def _within(points, target, limit, budget, deadline):
    # A nearest vertex within the threshold proves proximity. For the rest,
    # exactly test triangles intersecting the threshold box. Limit both total
    # candidate work and peak expansion when large triangles overlap.
    check_time(deadline)
    close = cKDTree(target.vertices).query(points, distance_upper_bound=limit)[0] <= limit
    check_time(deadline)
    undecided = np.flatnonzero(~close)
    if not len(undecided):
        return close
    tree = target.triangles_tree
    triangles = target.triangles
    for i in undecided:
        check_time(deadline)
        p = points[i]
        bounds = np.r_[p-limit, p+limit]
        count = tree.count(bounds)
        budget[0] -= count
        if budget[0] < 0 or count > 50_000:
            raise Refusal("surface comparison exceeded its work budget")
        if count:
            ids = np.fromiter(tree.intersection(bounds), dtype=np.int64, count=count)
            closest = trimesh.triangles.closest_point(triangles[ids], np.broadcast_to(p, (count, 3)))
            if not np.isfinite(closest).all():
                raise Refusal("invalid surface distances")
            close[i] = (np.linalg.norm(closest - p, axis=1) <= limit).any()
    return close


def check_surface(source, candidate, deadline, budget, *, preserve_winding=False):
    check_time(deadline)
    if (not np.isfinite(candidate.vertices).all() or not source.area > 0
            or not np.isfinite(candidate.area)
            or abs(candidate.area / source.area - 1) > MAX_AREA_CHANGE):
        raise Refusal("surface area changed by more than 1% or was invalid")
    if np.max(np.abs(source.bounds - candidate.bounds)) > MAX_DRIFT_MM:
        raise Refusal("outer bounds moved over 0.5 mm")
    changes = _changed(source, candidate, preserve_winding)
    for (a, b), changed in zip(((source, candidate), (candidate, source)), changes):
        # Extra witnesses protect rare edits without diluting the p95 screen.
        if len(changed) and not _within(changed, b, MAX_DRIFT_MM, budget, deadline).all():
            raise Refusal("a changed face moved more than 0.5 mm")
        samples = _sample(a)
        near = _within(samples, b, P95_MM, budget, deadline)
        if near.sum() < 0.95 * len(samples):
            raise Refusal("over 5% of surface samples moved more than 0.15 mm")
        if not _within(samples[~near], b, MAX_DRIFT_MM, budget, deadline).all():
            raise Refusal("a surface sample moved more than 0.5 mm")
    check_time(deadline)
