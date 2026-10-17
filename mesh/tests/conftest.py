"""Never let service tests use the production /work path."""
import atexit
import os
import tempfile

_storage = tempfile.TemporaryDirectory(prefix='stlhub-mesh-tests-')
os.environ['MESH_WORK_ROOT'] = _storage.name
atexit.register(_storage.cleanup)
