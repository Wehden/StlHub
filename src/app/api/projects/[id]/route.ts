import { NextResponse } from "next/server";
import fs from "node:fs";
import { deleteProject, getGenerations, getMessages, getProject, renameProject } from "@/lib/queries";
import { scadPath, stlPath, thumbnailPath } from "@/lib/storage";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const messages = getMessages(id);
  const generations = getGenerations(id);
  return NextResponse.json({ project, messages, generations });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => ({}));
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  renameProject(id, name);
  return NextResponse.json({ project: getProject(id) });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const generations = getGenerations(id);
  for (const gen of generations) {
    for (const file of [scadPath(gen.id), stlPath(gen.id), thumbnailPath(gen.id)]) {
      fs.rm(file, { force: true }, () => {});
    }
  }
  deleteProject(id);
  return NextResponse.json({ ok: true });
}
