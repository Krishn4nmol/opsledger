import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface Section {
  ref: string;
  doc: string;
  heading: string;
  effective: string;
  text: string;
}

let cache: Section[] | undefined;

export function loadSections(): Section[] {
  if (cache) return cache;
  const dir = path.join(process.cwd(), "content", "policies");
  cache = readdirSync(dir).filter((f) => f.endsWith(".md")).sort().flatMap((file) => {
    const raw = readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n");
    const doc = raw.match(/^# (.+)$/m)![1].trim();
    const effective = raw.match(/^Effective: (.+)$/m)![1].trim();
    return raw.split(/^## /m).slice(1).map((part) => {
      const [title, ...body] = part.split("\n");
      const [, num, heading] = title.match(/^§(\d+) (.+)$/)!;
      return { ref: `${doc} §${num}`, doc, heading: heading.trim(), effective, text: body.join(" ").trim() };
    });
  });
  return cache;
}

export const getSection = (ref: string) => loadSections().find((s) => s.ref === ref);

// Addendum sections that name one of these sections. An old rule must never reach the model without its change.
export function addendaFor(sections: Section[]): Section[] {
  return loadSections().filter(
    (s) => s.doc.startsWith("Addendum") && !sections.includes(s) && sections.some((t) => new RegExp(`${t.ref}(?!\\d)`).test(s.text)),
  );
}

export const sectionsHash = () =>
  createHash("sha256").update(JSON.stringify(loadSections())).digest("hex").slice(0, 16);
