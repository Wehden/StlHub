// This pilot is confined to a local adapter. A deployment needs separate
// release, resource and access controls before accepting a network endpoint.
export function layerPilotEnabled() {
  return process.env.STL_LOCAL_LAYER_PILOT === "1" &&
    (process.env.STL_LAYER_TOKEN?.length ?? 0) >= 32;
}
