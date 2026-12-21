import { REVIEW_MODEL_LABEL } from "@/lib/reviewModel";
import Link from "next/link";
import GuidedStart from "@/components/GuidedStart";

export const metadata = { title: "Getting started · STL.Hub", description: "Prepare a brief, compare images and inspect your first STL before printing." };

const lessons = [
  { title: "Start with one object", body: "Choose a clear silhouette, a stable base and two details that matter. For a photo, use a plain background and show the whole object." },
  { title: "Choose what to build", body: "Select Generate 3 images to request paid proposals from different AI models. Compare them and select Build this image once. For a photo or sketch, select Build from image to skip generation. You can leave while the model builds and return from Your models." },
  { title: "Inspect the first version", body: "Open Guided inspection. Rotate the view to check the base, thin features and openings. The longest side defaults to 60 mm. Image reconstruction can miss exact dimensions or fuse moving parts." },
  { title: "Preview one change", body: "Try repair, smoothing or orientation in Mesh tools. Rotating the view only changes the camera. Preview orientation changes how the part sits. Compare Before and After, then Save as new version or Discard preview." },
  { title: "Check the print", body: "Select the version you want and choose Download STL. Check dimensions, orientation, supports and the layer preview in your slicer before printing." },
];

export default function GettingStartedPage() {
  return <main className="mx-auto w-full max-w-4xl space-y-8 px-6 py-10">
    <header className="space-y-3">
      <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">Make your first model</h1>
      <p className="leading-7 text-neutral-300">Prepare an editable draft here for free, or <Link href="/app" className="text-accent underline">open the workspace</Link> to start directly.</p>
    </header>
    <GuidedStart />
    <section className="rounded-xl border border-border p-5">
      <h2 className="text-xl font-medium">Already have an STL?</h2>
      <p className="mt-2 leading-6 text-neutral-300"><Link href="/app#stl-import" className="text-accent underline">Import an STL</Link> to repair, smooth, orient or make it solid. Saved edits keep your original intact.</p>
    </section>
    <section aria-labelledby="journey-heading">
      <h2 id="journey-heading" className="text-2xl font-semibold">The journey from idea to print</h2>
      <ol className="mt-4 divide-y divide-border">{lessons.map((lesson, index) => <li key={lesson.title} className="flex gap-4 py-5">
        <span aria-hidden="true" className="text-xl font-medium text-accent">{index + 1}</span>
        <div><h3 className="text-lg font-medium">{lesson.title}</h3><p className="mt-1 leading-7 text-neutral-300">{lesson.body}</p></div>
      </li>)}</ol>
      <p className="text-sm leading-6 text-neutral-300">Projects are private to your account. Optional paid {REVIEW_MODEL_LABEL} review sends the brief, measurements and four views through OpenRouter to Google. It cannot certify strength or printability.</p>
      <p className="mt-3 text-sm leading-6 text-neutral-300">Missing a build? Check your account and the project status before submitting again.</p>
    </section>
  </main>;
}
