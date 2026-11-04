/** Group volatile job IDs/paths without discarding the original diagnostic. */
export function failureCategory(message: string): string {
  if (/openscad/i.test(message) && /ETIMEDOUT|render budget|timed out/i.test(message)) return "OpenSCAD render timeout";
  if (/Parser error: syntax error/i.test(message)) return "OpenSCAD syntax error";
  if (/Mesh service .*failed \((404|410)\).*no such job/i.test(message)) return "Mesh job missing from service";
  if (/Failed to reach the mesh service|Lost contact with the mesh service/i.test(message)) return "Mesh service connection failure";
  if (/Gave up after \d+ minutes|TRELLIS.*budget|\/image_to_3d.*budget/i.test(message)) return "Mesh reconstruction timeout";
  return message.split("\n")[0].slice(0, 120);
}
