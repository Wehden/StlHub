# Example layer preview (local experiment)

Use this on a trusted single-user Linux machine with known test models. Leave both pilot variables unset for normal use. The adapter is excluded from the app image. There is no cluster configuration, printer integration or external model call.

The viewer compares the downloaded STL with extrusion centerlines at the same position in a fixed example slice. A missing wall can occur on a layer that also contains hundreds of valid paths. Toggle **STL outline** to see the planned paths alone. The example uses PrusaSlicer 2.5.0 Classic, 0.4 mm nozzle, two perimeters, 15% infill, 0.2 mm layers including the first, thin wall detection and supports off. A different profile may give a very different result. The preview does not model extrusion width, cooling, adhesion, strength, support or printer behavior.

## Run offline

Use Python 3.11+ with FastAPI, Uvicorn, NumPy, Shapely 2 and, for the tests, HTTPX and pytest. Use a trusted local PrusaSlicer 2.5.0 CLI (tested with the Debian Bookworm package). No engine binary or printer files are distributed here. From the repo root, with the Python environment active and the app dependencies installed, run the following in a local shell with no production credentials.

```bash
python -B -m pytest -q -p no:cacheprovider tools/layers
npm test
npm run build
npx playwright test tests/browser/layer-preview.spec.ts

export STL_LOCAL_LAYER_PILOT=1
export STL_LAYER_TOKEN="$(openssl rand -hex 32)"
export STL_LAYER_ENGINE=/usr/bin/prusa-slicer
export STORAGE_ROOT="$(mktemp -d)"
python -B -m uvicorn pilot:app --app-dir tools/layers --host 127.0.0.1 --port 3461 --workers 1 &
adapter=$!
trap 'kill "$adapter" 2>/dev/null || true' EXIT
npm run start -- --hostname 127.0.0.1 --port 3458
```

Use the local test ingress or a browser fixture with the same trusted identity headers as the app tests. Keep both services on loopback. The app trusts ingress headers. Do not expose it directly. Import a known binary fixture and choose **Preview layers** then **Slice this version**. Opening the viewer alone does no slicing. Close with Escape and switch versions to check that results stay with the selected version. Stop both processes after testing. The app keeps the imported project in the temporary storage root until you remove it.

## Constraints

- Only owner-authorized stored bytes are sent from the app to the adapter. The browser sends a generation ID and SHA-256. The app verifies the download, admission, response identity and current file before returning a private uncached result. The worker receives no project name, account identity, credentials or user-controlled CLI arguments.
- Binary STL only, up to one million triangles and 0.2–250 mm per axis. Coordinates must be finite and within ±10,000 mm. The worker strips metadata, moves the base to zero and centers XY on a 256 mm square plate. No scaling or rotation.
- One active task per local adapter. The child process runs in a fresh temporary directory with a reduced environment. Engine timeout 45 s, worker group timeout 65 s, CPU time 55 s per process, address space 3 GiB per process, file size 64 MiB. The parser checks the engine header, normalized settings digest, command dialect, line counts, layer grid, motion and bed coordinates. It returns at most one million extrusion segments (50,000 per layer). G-code stays in the temporary directory and is discarded on normal completion or handled failure. A hard crash may leave temporary files.
- The response starts with a little-endian 32-bit JSON byte length and a header of at most 2,048 bytes. Each following 11-byte record uses little-endian `<HBHHHH` with a one-based physical layer, role (1 wall, 2 gap fill, 3 infill) and XY start/end in 0.005 mm units. A very short move can round to a point. Skipped heights remain selectable. The geometric section uses each layer's midpoint.
- Up to 20 sections are sampled. Ambiguous cuts are skipped. A suggested check needs at least 5 mm and more than 10% of the sampled perimeter over 0.7 mm from a path. At most three locations are shown. A nearby path can mask a gap, a deliberate opening may look suspicious, and whole unsampled layers can be missed. Inspect your own slicer's toolpaths before printing.

## Before any shared deployment

This prototype is not a sandbox. The parser checks the output profile, not the executable's provenance. Require a verified runtime, no network access for the engine, isolated unprivileged execution, aggregate memory, process and disk limits, and scratch cleanup after crashes. Verify drain and task ownership through transport failure and restart before allowing retries. The app admission and adapter locks are process-local. A lost response cannot establish that the engine has stopped. Review packaging, licensing and operational capacity separately.
