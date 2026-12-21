# Upright image reconstructions

A newly admitted image job records `trellis-y-up-60mm-v1` in
`jobs.requested_frame`. The app asks for a 60 mm longest dimension. The
observed TRELLIS GLB and the mesh service STL use Y as up. Collection maps
each vertex and normal to (x, −z, y) once. This rotation preserves the
origin and float coordinates exactly. The bottom may be below zero. Place
the model on the bed in the slicer and choose a face if necessary. Turning
a model upright does not fix missing walls, give it a flat base or prove
that the generated subject faces the intended direction.

The app checks binary framing, finite coordinates, remote identity and a
broad 30–120 mm size range to catch collapsed geometry or mismatched units.
A repair may move the extrema. The raw baseline must measure 60 mm within
0.0005 mm. These are consistency checks, not an independent calibration.
Qualify a different provider or coordinate convention before enabling it.

## Collection and edits

The saved version records its actual transform in `generations.stl_frame`.
Replaying a late job uses its recorded request. STL uploads, existing versions,
jobs admitted before the migration and downstream edits of a saved STL
remain in their existing coordinates. A new image build from a previously
saved reference is a new admission.

The original GLB remains unchanged under `originals/`. A frame-aware app
verifies its SHA-256 before offering an edit result from that file. Only
repair and smooth support the original. Both the comparison baseline and
the proposed STL undergo the same conversion. Smoothing also checks vertex
movement against the reported maximum, allowing 0.002 mm for serialization.
If any check fails, the saved STL remains available. A missing or over
64 MiB optional archive does not prevent saving a valid STL.

Concurrent collectors render under private subdirectories of
`collections/<job>/`. Only the writer that creates the generation may
publish the matching files. A crash can leave temporary files. Successful
collection and project deletion remove the job's staging directory.
Never remove the remote original as a cleanup shortcut.

## Download hold

A malformed or over 64 MiB required result pauses collection for that job.
The app retains the remote job without acknowledgement. Other jobs may
continue. The internal release status reports the number of holds as
`held`. CD fails before promotion and attempts to reopen admissions only
after verifying unchanged images. Check the release receipt and follow
[drain recovery](cd.md#recovery-operations) if admissions stayed closed.

Inspect the mesh journal for the matching job ID, artifact length and format.
Preserve the source and compare with the service response. Resolve transport
or producer issues first. After admissions reopen, the owner can choose
**Retry download** in the project. This reads the same completed job. It
never submits another reconstruction. A transient failure keeps the hold.
Verify the saved STL, matching generation, remote acknowledgement and
zero holds before rerunning CD. If the result cannot be recovered, retain
the evidence and escalate for reconciliation. Do not acknowledge an invalid
result or delete a project to unblock CD.

## Rollback

Set `STL_TRELLIS_LEGACY_AXES=1` on the frame-aware app to revert future
admissions. Keep the frame-aware collector running for all outstanding jobs.
No database rewrite is required. Older readers see `raw_available=0` on
converted versions, so cannot initiate an unrotated edit from the archive.
They cannot safely collect a pending v1 job.

Never overlap legacy and frame-aware writers. A legacy collector can
overwrite a converted file after its generation has committed. Even the
legacy release status handler may collect and acknowledge unfinished jobs.
Use the Recreate deployment and verify the previous processes have stopped
before allowing another writer to use the same volume.

Before downgrading to a binary without frame support, drain work, verify
remote activity and all other release gates, and inspect these rows in the
app database with a read-only connection.

```sql
SELECT id, status, stage, remote_job_id, mesh_acked,
       mesh_submission_json IS NOT NULL AS submission_pending
FROM jobs
WHERE requested_frame IS NOT NULL
  AND (status IN ('queued', 'running')
       OR (remote_job_id IS NOT NULL AND mesh_acked = 0)
       OR (generation_id IS NULL AND mesh_submission_json IS NOT NULL));
```

Require zero unresolved jobs. Include ambiguous submissions, held results
and late errors in reconciliation. A single missing remote status cannot
prove a submission was rejected. Keep the frame-aware build if in doubt.
Separately retain a compatible reader for any outstanding experimental
export jobs. Do not roll back by restoring an older copy of user data.
