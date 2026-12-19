import { REVIEW_MODEL_LABEL } from "@/lib/reviewModel";
import Link from "next/link";
import GuidedStart from "@/components/GuidedStart";

export const metadata = { title: "Getting started · STL.Hub", description: "Your first model: choose an approach, describe it, inspect the result, and prepare an STL for printing." };
const lessons = [
  { title: "Choose a small first project", goal: "Know what kind of result you are asking for.", body: "Try a figurine or a simple sculpture before attempting a working mechanism. Choose Generate an image to start with a description, or Upload an image to use a photo or sketch. Image-based models do not guarantee exact dimensions.", check: "Can you name the object and the two or three features that matter most?" },
  { title: "Describe, then build", goal: "Turn your idea into a brief you can evaluate.", body: "Include shape, intended use, and any important dimensions. The build method and model selector are separate choices. Select Design it to request three paid image proposals from different AI models. Compare them and choose Build this image; only the selected image starts reconstruction. Reconstruction takes minutes on a shared GPU. Once queued or running, you can leave and return; avoid repeatedly submitting the same request.", check: "Have you given enough detail to tell whether the result matches your intent?" },
  { title: "Inspect before you improve", goal: "Notice what is right and what needs work.", body: "Open Guided inspection on the project page, or keep Expert mode. Orbit and zoom around the model. Check its base, openings, thin features, and overall shape. Select version thumbnails to compare results. The selected version is the target for edits, reviews, and Download STL. An attractive render is not proof of correct scale or function.", check: "Can you identify one specific change, rather than asking to fix everything?" },
  { title: "Make one controlled change", goal: "Keep a good version while you explore.", body: "Mesh tools offers orientation, repair, and smoothing previews. A rotation changes the saved geometry's orientation; orbiting the viewer only changes your view. Compare Before and After, then Save as new version or Discard preview. Saving selects the new version. Repair cannot add a working door or thicken a strut; destructive repairs are rejected.", check: "Does the new version preserve the features you wanted to keep?" },
  { title: "Review and prepare to print", goal: "Move from a plausible shape to a checked print plan.", body: `Review this version runs an optional paid ${REVIEW_MODEL_LABEL} review. It sends your brief, measurements, and four STL views to OpenRouter/Google. It does not change geometry or certify physics, strength, watertightness, or function. Download the selected STL, then check dimensions, orientation, supports, and the layer preview in your slicer.`, check: "Have you checked the actual sliced result, including scale and unsupported features?" },
];
export default function GettingStartedPage() {
  return <main className="mx-auto w-full max-w-6xl space-y-12 px-6 py-10 md:py-16">
    <section className="max-w-3xl space-y-5">
      <p className="text-xs font-medium uppercase tracking-widest text-accent">Learn by making</p>
      <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">Your first idea,<br />one step at a time.</h1>
      <p className="text-lg leading-8 text-neutral-300">Make a small model, learn how to judge it, and take an STL to your slicer. Start with the guide below or keep all the controls in the expert workspace.</p>
      <div className="flex flex-wrap gap-3"><a href="#guided-start" className="rounded-lg bg-accent px-5 py-3 text-sm font-medium text-white">Start with guidance</a><Link href="/app" className="rounded-lg border border-border px-5 py-3 text-sm hover:border-accent">Open expert workspace</Link></div>
      <p className="text-sm leading-6 text-neutral-400">Your workspace starts empty. Projects, conversations, versions, and downloads belong to your account. A project link does not grant someone else access.</p>
    </section>
    <section className="rounded-xl border border-border p-6"><h2 className="text-xl font-medium">Already have an STL?</h2><p className="mt-2 text-neutral-300">Import your existing model, then preview repair, smoothing, orientation, or Make solid. Each saved edit becomes a new version; your original stays available.</p><Link href="/app#stl-import" className="mt-3 inline-block text-accent underline">Import an STL →</Link></section>
    <GuidedStart />
    <section aria-labelledby="journey-heading">
      <h2 id="journey-heading" className="text-2xl font-semibold">The journey from idea to print</h2>
      <p className="mt-2 text-neutral-400">Come back to these checkpoints as your first project takes shape.</p>
      <ol className="mt-6 space-y-4">{lessons.map((lesson, index) => <li key={lesson.title} className="grid gap-4 rounded-xl border border-border bg-surface p-6 md:grid-cols-[3rem_1fr]">
        <span aria-hidden="true" className="text-3xl font-light text-accent">0{index + 1}</span>
        <div><h3 className="text-xl font-medium">{lesson.title}</h3><p className="mt-1 text-sm text-accent">{lesson.goal}</p><p className="mt-3 leading-7 text-neutral-300">{lesson.body}</p><p className="mt-4 border-l-2 border-accent pl-4 text-sm leading-6"><strong>Before moving on:</strong> {lesson.check}</p></div>
      </li>)}</ol>
    </section>
    <section className="grid gap-6 border-t border-border pt-8 md:grid-cols-2" aria-label="Help with common problems">
      <div><h2 className="text-lg font-medium">If something goes wrong</h2><p className="mt-3 text-sm leading-7 text-neutral-300">Check the project’s queued/running status before trying again. Read any failure message. If an edit is worse, discard its preview or select an earlier version. If your models disappear, check your signed-in account.</p></div>
      <div><h2 className="text-lg font-medium">Ready for more control?</h2><p className="mt-3 text-sm leading-7 text-neutral-300">The expert workspace keeps all build methods and model selectors together. You can use it at any time; guided start uses the same projects and generation workflow.</p><Link className="mt-3 inline-block text-sm text-accent underline" href="/app">Go to expert workspace →</Link></div>
    </section>
  </main>;
}
