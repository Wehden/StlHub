# STL.Hub

Design 3D-printable parts by chatting, store them, and see every model in one gallery.

STL.Hub is a self-hosted Next.js app. You describe a part in a chat interface, an LLM
writes an [OpenSCAD](https://openscad.org/) script for it, and the app compiles that
script to an STL (and a preview thumbnail) with the OpenSCAD CLI. Every model lives in
its own chat thread so you can keep refining it, and every version is kept in local
storage.

The chat is powered by a self-hosted [Ollama](https://ollama.com/) instance running
`qwen2.5:7b`, called over its OpenAI-compatible `/v1/chat/completions` endpoint.

## Requirements

- [Node.js](https://nodejs.org/) 20+
- [OpenSCAD](https://openscad.org/) CLI (`openscad` must be on your `PATH`)
- Access to an Ollama endpoint serving `qwen2.5:7b`, and its API key

## Setup

```bash
npm install
cp .env.local.example .env.local
# edit .env.local and set LAMINAR_KEY (and OLLAMA_BASE_URL/OLLAMA_MODEL if not using
# the defaults, which point at https://ollama.wehden.com running qwen2.5:7b)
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
  back to the model on the next message so it can fix it.

## Data

Everything is stored locally under `./storage/`:

- `storage/app.db` — SQLite database (projects, chat messages, generation metadata)
- `storage/scad/`, `storage/stl/`, `storage/thumbnails/` — generated files per version

Nothing here is synced anywhere else; back up the `storage/` directory if you want to
keep your models.
