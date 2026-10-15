/** Keep HTTP/proxy/auth failures separate from fetch transport failures. */
export async function readApiResponse(response: Response) {
  if (response.redirected || response.status === 401 || response.status === 403)
    throw new Error("Your session needs attention. Sign in again, then check this model before retrying.");
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `The server returned HTTP ${response.status}. Check this model before retrying; the request may have reached the server.`);
  if (!data || typeof data !== "object") throw new Error("The server returned an unexpected response. Check this model before retrying.");
  return data;
}
export function requestFailure(error: unknown) {
  return error instanceof Error && error.name !== "TypeError"
    ? error.message
    : "The connection was interrupted. Your build may still be running; refresh this model before retrying.";
}
