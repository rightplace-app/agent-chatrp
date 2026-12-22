import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@rightplace/ui";

type Option = { optionId: string; name: string; kind: string };

/**
 * A permission request from the agent. A long request (a command, a file
 * list) shows its first lines with a "Show more" control, so the answer
 * buttons stay in view; long button labels wrap inside the card.
 */
export function PermissionCard({ title, options, onAnswer }: { title: string; options: Option[]; onAnswer(optionId: string): void }) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [title, open]);
  // Opening or closing the text changes the card's height: bring the answer buttons back into view.
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    optionsRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  return (
    <div className="comp-agent-chat-view__permission min-w-0 rounded-lg border border-border p-3" role="group" aria-label="Permission request">
      <p ref={textRef}
        className={`comp-agent-chat-view__permission-title whitespace-pre-wrap break-words font-medium ${open ? "max-h-[30vh] overflow-y-auto" : "line-clamp-4"}`}>
        {title}
      </p>
      {(long || open) && (
        <button type="button" className="comp-agent-chat-view__permission-expand mt-1 opacity-70 hover:underline hover:opacity-100"
          aria-expanded={open} onClick={() => { toggled.current = true; setOpen((v) => !v); }}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
      <div ref={optionsRef} className="comp-agent-chat-view__permission-options mt-2 flex flex-wrap gap-2">
        {options.map((option) => (
          <Button key={option.optionId} size="sm" variant={option.kind.startsWith("allow") ? "default" : "outline"}
            className="comp-agent-chat-view__permission-option h-auto min-h-8 max-w-full whitespace-normal wrap-anywhere py-1.5 text-left"
            onClick={() => onAnswer(option.optionId)}>
            {option.name}
          </Button>
        ))}
      </div>
    </div>
  );
}
