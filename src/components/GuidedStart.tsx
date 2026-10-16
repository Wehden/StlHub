"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { GUIDED_DRAFT_KEY, type GuidedMethod } from "@/lib/guidedStart";

const paths: { method: GuidedMethod; title: string; detail: string; example: string }[] = [
  { method: "auto", title: "Make a character or sculpture", detail: "Start with a description. An image is generated, then reconstructed into a mesh. Allow a few minutes.", example: "A small seated owl figurine with folded wings, a rounded body, one connected piece, and a flat base." },
  { method: "parametric", title: "Make a dimensioned part", detail: "Use Parametric for a spacer, bracket, or other geometric part. Specify dimensions in millimeters; verify the result before printing.", example: "A solid cylindrical spacer, 30 mm outer diameter, 6 mm center hole, and 5 mm thick." },
  { method: "uploaded-image", title: "Start from a photo or sketch", detail: "Choose Your image → 3D. You will attach the image in the workspace. Reconstruction produces a mesh, not an editable CAD script.", example: "Recreate the main object in my image as one connected piece. Keep its distinctive features and give it a stable base." },
];
const button = "rounded-lg border border-border px-4 py-2 text-sm hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent";

export default function GuidedStart() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [method, setMethod] = useState<GuidedMethod>("auto");
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const selected = paths.find(path => path.method === method)!;
  function move(next: number) {
    setStep(next);
    setError("");
    requestAnimationFrame(() => heading.current?.focus());
  }
  function continueToWorkspace() {
    try {
      sessionStorage.setItem(GUIDED_DRAFT_KEY, JSON.stringify({ method, prompt: prompt.trim() }));
      router.push("/app?guided=1");
    } catch {
      setError("Your browser could not keep this draft. Copy your brief, then open Expert workspace and paste it there.");
    }
  }
  return <section id="guided-start" aria-labelledby="guided-heading" className="scroll-mt-6 rounded-2xl border border-accent/40 bg-surface p-6 md:p-8">
    <p className="text-xs font-medium uppercase tracking-widest text-accent">Guided start · Step {step + 1} of 3</p>
    <h2 ref={heading} tabIndex={-1} id="guided-heading" className="mt-2 text-2xl font-semibold focus:outline-none">{["What would you like to make?", "Give your model a clear brief", "Review your starting point"][step]}</h2>
    {step === 0 && <fieldset className="mt-6 grid gap-3 md:grid-cols-3">
      <legend className="sr-only">Choose your starting point</legend>
      {paths.map(path => <label key={path.method} className={`cursor-pointer rounded-xl border p-4 ${method === path.method ? "border-accent bg-accent/10" : "border-border"}`}>
        <input type="radio" name="starting-point" checked={method === path.method} onChange={() => setMethod(path.method)} className="mr-2 accent-accent" />
        <span className="font-medium">{path.title}</span><p className="mt-3 text-sm leading-6 text-neutral-300">{path.detail}</p>
      </label>)}
    </fieldset>}
    {step === 1 && <div className="mt-5 space-y-4">
      <p className="text-sm leading-6 text-neutral-300">Describe the object, what it should do, and the features you need. Start with one object. {method === "parametric" ? "Include sizes, hole diameters, and clearances in millimeters." : "Describe its shape, pose, and base. A visual resemblance does not establish mechanical function."}</p>
      <label className="block text-sm font-medium" htmlFor="guided-brief">Your brief</label>
      <textarea id="guided-brief" value={prompt} onChange={e => setPrompt(e.target.value)} maxLength={8000} rows={5} placeholder={selected.example} className="w-full rounded-lg border border-border bg-background p-4 text-sm focus:border-accent focus:outline-none" />
      <button type="button" className={button} onClick={() => setPrompt(selected.example)}>Use this example</button>
      <p className="text-xs text-neutral-400">{method === "uploaded-image" ? "You can leave this blank and attach your image in the next screen." : "Use the example or write your own brief to continue."}</p>
    </div>}
    {step === 2 && <div className="mt-5 space-y-4">
      <p className="font-medium">{selected.title}</p>
      <p className="whitespace-pre-wrap rounded-lg bg-background p-4 text-sm leading-6">{prompt.trim() || "Attach your image in the workspace; no additional brief yet."}</p>
      <p className="text-sm leading-6 text-neutral-300">Next, review the selected build method and available model. {method === "uploaded-image" && "Attach your image. "}Select <strong>Design it</strong> when you are ready. Opening the workspace does not create a project or start generation.</p>
      <p className="text-xs leading-5 text-neutral-400">Your projects are private to your account. Some methods send your description or image to external AI providers. The optional Argon engineering review is paid and separate from generation.</p>
    </div>}
    {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
    <div className="mt-6 flex flex-wrap gap-3">
      {step > 0 && <button type="button" className={button} onClick={() => move(step - 1)}>Back</button>}
      {step < 2 ? <button type="button" disabled={step === 1 && method !== "uploaded-image" && !prompt.trim()} className={`${button} bg-accent text-white disabled:opacity-40`} onClick={() => move(step + 1)}>Continue</button> : <button type="button" className={`${button} bg-accent text-white`} onClick={continueToWorkspace}>Review in workspace</button>}
    </div>
  </section>;
}
