export interface ParsedFrontmatter {
  fields: Record<string, string | string[]>;
  body: string;
}

export interface TriggerClauses {
  cleanDescription: string;
  positiveTriggers: string[];
  negativeTriggers: string[];
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

export function parseFrontmatter(content: string): ParsedFrontmatter {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { fields: {}, body: normalized };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { fields: {}, body: normalized };
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const afterEnd = normalized.slice(endIdx + 4);
  const body = afterEnd.startsWith("\n") ? afterEnd.slice(1) : afterEnd;

  const fields: Record<string, string | string[]> = {};
  const lines = yamlBlock.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i++;
      continue;
    }
    const key = match[1]!;
    const rest = (match[2] ?? "").trim();

    // Block scalar (>- , > , |- , |)
    if (/^[>|][+-]?$/.test(rest)) {
      const folded = rest.startsWith(">");
      const blockLines: string[] = [];
      i++;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        if (nextLine.trim() === "") {
          blockLines.push("");
          i++;
          continue;
        }
        if (!/^\s+/.test(nextLine)) break;
        blockLines.push(nextLine.trim());
        i++;
      }
      fields[key] = (folded ? blockLines.join(" ") : blockLines.join("\n")).replace(/\s+/g, " ").trim();
      continue;
    }

    // Inline array: [a, b, c]
    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      fields[key] = inner
        ? inner.split(",").map((item) => unquote(item)).filter(Boolean)
        : [];
      i++;
      continue;
    }

    // Multi-line YAML list
    if (rest === "") {
      const items: string[] = [];
      const continuation: string[] = [];
      i++;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        if (!/^\s+/.test(nextLine) && nextLine.trim() !== "") break;
        const listMatch = /^\s+-\s+(.*)$/.exec(nextLine);
        if (listMatch) {
          items.push(unquote(listMatch[1] ?? ""));
        } else if (nextLine.trim()) {
          continuation.push(nextLine.trim());
        }
        i++;
      }
      if (items.length > 0) {
        fields[key] = items;
      } else if (continuation.length > 0) {
        fields[key] = unquote(continuation.join(" "));
      } else {
        fields[key] = "";
      }
      continue;
    }

    fields[key] = unquote(rest);
    i++;
  }

  return { fields, body };
}

function splitTriggerList(raw: string): string[] {
  return raw
    .replace(/\([^)]*\)/g, " ") // strip parenthetical pointers like "(use Art)" so they don't pollute triggers
    .split(/[,;|\n]|\s+OR\s+/)
    .map((s) => s.replace(/^["'`\s.-]+|["'`\s.]+$/g, "").trim())
    .filter((s) => s.length >= 2 && s.length <= 80);
}

export function extractTriggerClauses(description: string): TriggerClauses {
  const positiveTriggers: string[] = [];
  const negativeTriggers: string[] = [];
  let clean = description;

  // Match NOT FOR / DO NOT USE FOR / DON'T USE FOR / AVOID WHEN clauses first
  const negRegex = /\b(?:NOT\s+FOR|DO\s+NOT\s+USE\s+(?:FOR|WHEN)|DON['’]T\s+USE\s+(?:FOR|WHEN)|AVOID\s+(?:FOR|WHEN))\b[:\s-]*(.+?)(?=(?:\.\s+(?:[A-Z]|USE\s+WHEN)|$))/gi;
  for (const m of description.matchAll(negRegex)) {
    if (m[1]) {
      negativeTriggers.push(...splitTriggerList(m[1]));
    }
  }
  clean = clean.replace(negRegex, " ");

  // Match USE WHEN / TRIGGER WHEN / ACTIVATE WHEN clauses
  const posRegex = /\b(?:USE\s+WHEN|TRIGGER\s+WHEN|ACTIVATE\s+(?:THIS\s+SKILL\s+)?WHEN|USE\s+THIS\s+(?:SKILL\s+)?WHEN)\b[:\s-]*(.+?)(?=(?:\.\s+[A-Z]|$))/gi;
  for (const m of clean.matchAll(posRegex)) {
    if (m[1]) {
      positiveTriggers.push(...splitTriggerList(m[1]));
    }
  }

  const cleanDescription = clean.replace(/\s+/g, " ").trim();
  return {
    cleanDescription,
    positiveTriggers: Array.from(new Set(positiveTriggers)),
    negativeTriggers: Array.from(new Set(negativeTriggers)),
  };
}

export function extractMarkdownSummary(body: string): { headings: string[]; firstParagraph: string } {
  const headings: string[] = [];
  const paraLines: string[] = [];
  let inCode = false;
  let foundPara = false;

  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    const h = /^#{1,3}\s+(.+)$/.exec(line);
    if (h) {
      const title = h[1]!.replace(/[#`*[\]()]/g, "").trim();
      if (title.length >= 2 && title.length <= 80 && headings.length < 12) {
        headings.push(title);
      }
      if (foundPara) break;
      continue;
    }

    if (!line) {
      if (foundPara) break;
      continue;
    }

    if (line.startsWith("|") || line.startsWith(">") || line.startsWith("---")) continue;

    foundPara = true;
    paraLines.push(line.replace(/[`*_[\]]/g, ""));
    if (paraLines.join(" ").length > 260) break;
  }

  return {
    headings,
    firstParagraph: paraLines.join(" ").slice(0, 280).trim(),
  };
}

export function splitIdentifier(id: string): string[] {
  return id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[-_./:]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}
