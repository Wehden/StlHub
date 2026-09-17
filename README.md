# STL.Hub

Design 3D-printable parts by chatting, store them, and see every model in one gallery.

STL.Hub is a self-hosted Next.js app. You describe a part in a chat interface, Claude
writes an [OpenSCAD](https://openscad.org/) script for it, and the app compiles that
script to an STL (and a preview thumbnail) with the OpenSCAD CLI. Every model lives in
its own chat thread so you can keep refining it, and every version is kept in local
storage.

The chat is powered by shelling out to the [Claude Code](https://claude.com/claude-code)
CLI (`claude -p ...`) rather than calling the Anthropic API directly, so it reuses
whatever Claude Code login already exists on this machine — **no separate API key is
required**.

## Requirements

- [Node.js](https://nodejs.org/) 20+
- [OpenSCAD](https://openscad.org/) CLI (`openscad` must be on your `PATH`)
- [Claude Code](https://claude.com/claude-code) installed and logged in (`claude` must
  be on your `PATH`; run `claude auth` if you haven't logged in yet)

## Setup

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## How it works

- **Gallery** (`/`) — every model you've created, with its latest render as a thumbnail.
- **Model page** (`/project/[id]`) — a chat thread on the right, a live 3D viewer of the
  current STL on the left. Ask for changes and the model updates in place.
- Each chat turn that produces valid OpenSCAD code becomes a new **generation**: the
  `.scad` source, the compiled `.stl`, and a `.png` thumbnail, stored under `storage/`
  (gitignored) and tracked in a local SQLite database (`storage/app.db`).
- If the generated OpenSCAD fails to compile, the error is shown in the chat and fed
  back to Claude on the next message so it can fix it.

## Data

Everything is stored locally under `./storage/`:

- `storage/app.db` — SQLite database (projects, chat messages, generation metadata)
- `storage/scad/`, `storage/stl/`, `storage/thumbnails/` — generated files per version

Nothing here is synced anywhere else; back up the `storage/` directory if you want to
keep your models.
