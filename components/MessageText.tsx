"use client";

import { useState } from "react";
import type { Section } from "@/lib/policies";

export default function MessageText({ text, sections }: { text: string; sections: Section[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const section = sections.find((s) => s.ref === open);
  return (
    <>
      {text.split(/\n+/).map((line, i) => (
        <p key={i}>
          {line.split(/(\[[^\[\]]+? §\d+\])/g).map((part, j) => {
            const ref = part.match(/^\[(.+ §\d+)\]$/)?.[1];
            if (!ref) return part;
            return (
              <button key={j} className="cite" aria-expanded={open === ref} onClick={() => setOpen(open === ref ? null : ref)}>{ref}</button>
            );
          })}
        </p>
      ))}
      {section && (
        <blockquote>
          <strong>{section.ref}, {section.heading}</strong>
          <span>In force from {section.effective}</span>
          {section.text}
        </blockquote>
      )}
    </>
  );
}
