export const cleanupMessage = "Model removed. Build cleanup will continue automatically.";

/** A sign-in redirect or an outage page is not a deletion receipt. */
export async function deletionReceipt(response: Response) {
  if (response.redirected) throw new Error("Could not confirm deletion.");
  const receipt = await response.json();
  if (response.status === 202 && receipt?.ok === true && receipt.cleanupPending === true) return "pending";
  if (response.status === 200 && receipt?.ok === true && !receipt.cleanupPending) return "complete";
  throw new Error("Could not confirm deletion.");
}
