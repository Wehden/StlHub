"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { GUIDED_DRAFT_KEY, type GuidedMethod } from "@/lib/guidedStart";

const examples = [
  { title: "Practical · Ring dish", text: "A shallow oval ring dish with a broad flat base, rounded rim and a raised leaf at one end." },
  { title: "Creative · Pickled sea donkeys", text: "Two tiny sea donkeys peeking over the rim of an open pickle jar. Give them curled tails, long ears and pickle-green scales. Make the jar and creatures one sculpture with a flat bottom." },
];

export function BriefExamples({ onChoose }: { onChoose: (text: string) => void }) {
  return <div role="group" aria-label="Editable examples" className="flex flex-wrap items-center gap-2">
    <span className="text-sm text-neutral-300">Try an example</span>
    {examples.map(({ title, text }) => (
      <button key={title} type="button" className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm hover:border-accent" onClick={() => onChoose(text)}>{title}</button>
    ))}
  </div>;
}

const paths: { method: GuidedMethod; title: string; detail: string }[] = [
  { method: "auto", title: "Describe an idea", detail: "Generate three paid images and choose one to build in 3D." },
  { method: "uploaded-image", title: "Use a photo or sketch", detail: "Attach your image in the workspace and build directly from it." },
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
    <h2 ref={heading} tabIndex={-1} id="guided-heading" className="mt-2 text-2xl font-semibold focus:outline-none">{["How would you like to start?", "Describe your model", "Review your starting point"][step]}</h2>
    {step === 0 && <fieldset className="mt-6 grid gap-3 md:grid-cols-2">
      <legend className="sr-only">Choose your starting point</legend>
      {paths.map(path => <label key={path.method} className={`cursor-pointer rounded-xl border p-4 ${method === path.method ? "border-accent bg-accent/10" : "border-border"}`}>
        <input type="radio" name="starting-point" checked={method === path.method} onChange={() => setMethod(path.method)} className="mr-2 accent-accent" />
        <span className="font-medium">{path.title}</span><p className="mt-3 text-sm leading-6 text-neutral-300">{path.detail}</p>
      </label>)}
    </fieldset>}
    {step === 1 && <div className="mt-5 space-y-4">
      <label className="block text-sm text-neutral-300" htmlFor="guided-brief">
        {method === "uploaded-image" ? "Optional • Note any details to keep. You’ll attach the image later." : "Describe the shape, base and features you want to keep."}
      </label>
      <textarea id="guided-brief" value={prompt} onChange={e => setPrompt(e.target.value)} maxLength={8000} rows={5} className="w-full rounded-lg border border-border bg-background p-4 text-base focus:border-accent focus:outline-none" />
      {method === "auto" && <BriefExamples onChoose={setPrompt} />}
    </div>}
    {step === 2 && <div className="mt-5 space-y-4">
      <p className="font-medium">{selected.title}</p>
      <p className="whitespace-pre-wrap rounded-lg bg-background p-4 text-sm leading-6">{prompt.trim() || "No additional notes."}</p>
      <p className="text-sm leading-6 text-neutral-300">
        {method === "uploaded-image" ? <>Attach a photo or sketch and select <strong>Build from image</strong>.</> : <>Select <strong>Generate 3 paid images</strong> to send your description to paid AI providers.</>}
        {" "}Opening the workspace only transfers your draft.
      </p>
    </div>}
    {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
    <div className="mt-6 flex flex-wrap gap-3">
      {step > 0 && <button type="button" className={button} onClick={() => move(step - 1)}>Back</button>}
      {step < 2 ? <button type="button" disabled={step === 1 && method !== "uploaded-image" && !prompt.trim()} className={`${button} bg-accent text-white disabled:opacity-40`} onClick={() => move(step + 1)}>Continue</button> : <button type="button" className={`${button} bg-accent text-white`} onClick={continueToWorkspace}>Review in workspace</button>}
    </div>
  </section>;
}
