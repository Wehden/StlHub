import { requestIdentity, authenticationRequired, privateJson } from '@/lib/identity';
import { getOwnedGeneration } from '@/lib/queries';
import { getColorPreview } from '@/lib/preview';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const generation = getOwnedGeneration(id, identity);
  if (!generation?.has_stl || !generation.scad_code) {
    return privateJson({ error: 'No color source available' }, { status: 404 });
  }
  try {
    return privateJson(await getColorPreview(id));
  } catch (error) {
    console.error(`Color preview failed for ${id}:`, error);
    return privateJson({ error: 'Color preview unavailable' }, { status: 503 });
  }
}
