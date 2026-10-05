export function MessageContent({ content }: { content: string }) {
  // Keep source available without making every generated script a full page.
  const parts = content.split(/(```[\s\S]*?```)/g);
  return <>{parts.map((part, index) => part.startsWith("```") ? (
    <details key={index} className="my-2 rounded border border-border p-2">
      <summary className="cursor-pointer text-xs text-neutral-400">View source code</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre text-xs">{part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}</pre>
    </details>
  ) : <span key={index} className="whitespace-pre-wrap break-words">{part}</span>)}</>;
}
