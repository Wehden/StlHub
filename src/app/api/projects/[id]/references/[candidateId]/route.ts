import { db } from "@/lib/db";
import { getOwnedProject } from "@/lib/queries";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
export const runtime = "nodejs";
export async function GET(request:Request,{params}:{params:Promise<{id:string;candidateId:string}>}) {
  const identity=requestIdentity(request);
  if(!identity) return authenticationRequired();
  const {id,candidateId}=await params;
  if(!getOwnedProject(id,identity)) return privateJson({error:"Project not found"},{status:404});
  const row=db.prepare("SELECT c.image FROM reference_candidates c JOIN reference_sets s ON s.id=c.set_id WHERE c.id=? AND s.project_id=? AND c.status='ready'").get(candidateId,id) as {image:Buffer}|undefined;
  if(!row) return privateJson({error:"Image not found"},{status:404});
  const mime=row.image[0]===0xff && row.image[1]===0xd8 ? "image/jpeg" : row.image.subarray(0,4).toString()==="RIFF" ? "image/webp" : "image/png";
  return new Response(new Uint8Array(row.image),{headers:{"Content-Type":mime,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
