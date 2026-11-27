"use client";

import { useState } from "react";

export default function LogoutButton() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/cdn-cgi/access/logout", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
      });
      const signedOut = response.ok || response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400) ||
        ([400, 401, 403].includes(response.status) &&
          /\bNo Access cookie found\b/i.test(await response.text()));
      if (signedOut) {
        window.location.replace("/?signed_out=1");
        return;
      }
    } catch {
      // A transport failure leaves the Access session outcome unknown.
    }
    setFailed(true);
    setPending(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={signOut}
        disabled={pending}
        className="rounded border border-border px-3 py-1.5 text-sm text-neutral-300 hover:border-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {pending ? "Logging out…" : "Log out"}
      </button>
      {failed && <span role="alert">Could not log out. Please try again.</span>}
    </>
  );
}
