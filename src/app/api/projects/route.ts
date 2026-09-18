import { NextResponse } from "next/server";
import { createProject, listProjects } from "@/lib/queries";
import { DEFAULT_MODEL, isModelChoice } from "@/lib/modelChoices";

export async function GET() {
  const projects = listProjects();
  return NextResponse.json({ projects });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : "Untitled model";
  const model = isModelChoice(body?.model) ? body.model : DEFAULT_MODEL;
  const project = createProject(name, model);
  return NextResponse.json({ project }, { status: 201 });
}
