"""Isolated HTTP lifecycle fixture. Never included in the service image."""
import os
import time
from pathlib import Path
from types import SimpleNamespace
import trimesh
from app import jobs, trellis

trellis.reachable = lambda: True
if os.environ.get('FIXTURE_NO_WORKER') == '1':
    jobs.ensure_worker = lambda: None

def reconstruct(image, output, **kwargs):
    kwargs['session_starting']()
    kwargs['progress']('fixture GPU running', 0.2)
    while os.environ.get('FIXTURE_HOLD') == '1':
        time.sleep(0.05)
    Path(output).write_bytes(trimesh.creation.box(extents=[20,60,30]).export(file_type='glb'))

def condition(source, output, **kwargs):
    Path(output).write_bytes(trimesh.creation.box(extents=[20,60,30]).export(file_type='stl'))
    return SimpleNamespace(as_dict=lambda: {"watertight": True, "bodies_in": 1, "bodies_out": 1, "faces_in": 12, "faces_out": 12, "volume_drift_pct": 0, "rungs": [], "refused": None}, watertight=True, faces_in=12, faces_out=12)

jobs.trellis.reconstruct = reconstruct
jobs.condition = condition
time.sleep(float(os.environ.get('FIXTURE_START_DELAY_S', '0')))
from app.main import app  # noqa: E402,F401
