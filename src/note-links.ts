export type LinkpathResolver = (linkpath: string, sourcePath: string) => string | null;

type NoteScope = {
  path: string;
  root: HTMLElement;
  startFlag: string;
  exact: Map<string, string>;
  lower: Map<string, string>;
  fuzzy: Map<string, string>;
};

// Heading anchors Chromium prints, later rewritten from af:// into PDF destinations.
export function modifyDest(doc: Document | HTMLDivElement) {
  const data = new Map<string, string>();
  doc.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((heading: HTMLElement, i) => {
    const link = document.createElement("a");
    const flag = `${heading.tagName.toLowerCase()}-${i}`;
    link.href = `af://${flag}`;
    link.className = "md-print-anchor";
    heading.appendChild(link);

    if (heading.dataset.heading) {
      data.set(heading.dataset.heading, flag);
    }

    const headingText = headingLabel(heading);
    if (headingText) {
      data.set(headingText, flag);
      data.set(encodeURIComponent(headingText), flag);
      data.set(headingText.replace(/\s+/g, "-"), flag);
      data.set(headingText.toLowerCase().replace(/\s+/g, "-"), flag);
      const cleanText = headingText.replace(/[^\w\s-]/g, "").trim();
      if (cleanText && cleanText !== headingText) {
        data.set(cleanText, flag);
        data.set(cleanText.replace(/\s+/g, "-"), flag);
        data.set(cleanText.toLowerCase().replace(/\s+/g, "-"), flag);
      }
    }

    if (heading.id) {
      data.set(heading.id, flag);
    }
  });

  return data;
}

function convertMapKeysToLowercase(map: Map<string, string>) {
  return new Map(Array.from(map).map(([key, value]) => [key?.toLowerCase(), value]));
}

function noteRoots(doc: ParentNode): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>("[data-path]")).filter((el) => {
    const path = el.getAttribute("data-path");
    return Boolean(path) && !el.querySelector("[data-path]");
  });
}

function headingLabel(heading: HTMLElement): string {
  let text = "";
  heading.childNodes.forEach((node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.classList?.contains("md-print-anchor") || el.classList?.contains("blockid")) {
        return;
      }
    }
    text += node.textContent ?? "";
  });
  return text.trim();
}

function readHref(link: Element): string {
  const attr = link.getAttribute("href") ?? "";
  if (attr.startsWith("af://") || attr.startsWith("an://")) {
    return attr;
  }
  return (link as HTMLAnchorElement).href ?? attr;
}

function assignHref(el: HTMLAnchorElement, href: string) {
  el.setAttribute("href", href);
  el.href = href;
}

function anchorFlag(heading: HTMLElement): string | null {
  const link = heading.querySelector("a.md-print-anchor");
  if (!link) {
    return null;
  }
  const match = /^af:\/\/(.+)$/.exec(readHref(link));
  return match?.[1] ?? null;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function remember(map: Map<string, string>, key: string, flag: string) {
  if (key) {
    map.set(key, flag);
  }
}

function noteStartFlag(root: HTMLElement, index: number): string {
  const existing = root.dataset.bepNoteAnchor;
  if (existing) {
    return existing;
  }
  const flag = `note-${index}`;
  const link = root.ownerDocument.createElement("a");
  link.className = "md-print-anchor";
  link.href = `af://${flag}`;
  root.insertBefore(link, root.firstChild);
  root.dataset.bepNoteAnchor = flag;
  return flag;
}

function indexNote(root: HTMLElement, index: number): NoteScope {
  const exact = new Map<string, string>();
  const lower = new Map<string, string>();
  const fuzzy = new Map<string, string>();
  const addExact = (key: string, flag: string) => {
    remember(exact, key, flag);
    remember(lower, key.toLowerCase(), flag);
  };
  const addFuzzy = (key: string, flag: string) => {
    const cleanText = key.replace(/[^\w\s-]/g, "").trim();
    const keys = [key, encodeURIComponent(key), key.replace(/\s+/g, "-"), key.toLowerCase().replace(/\s+/g, "-")];
    if (cleanText && cleanText !== key) {
      keys.push(cleanText, cleanText.replace(/\s+/g, "-"), cleanText.toLowerCase().replace(/\s+/g, "-"));
    }
    for (const item of keys) {
      remember(fuzzy, item, flag);
      remember(fuzzy, item.toLowerCase(), flag);
    }
  };

  root.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((heading: HTMLElement) => {
    const flag = anchorFlag(heading);
    if (!flag) {
      return;
    }
    if (heading.dataset.heading) {
      addExact(heading.dataset.heading, flag);
      addFuzzy(heading.dataset.heading, flag);
    }
    const label = headingLabel(heading);
    if (label) {
      addExact(label, flag);
      addFuzzy(label, flag);
    }
    if (heading.id) {
      addExact(heading.id, flag);
      addFuzzy(heading.id, flag);
    }
  });

  return {
    path: root.getAttribute("data-path") ?? "",
    root,
    startFlag: noteStartFlag(root, index),
    exact,
    lower,
    fuzzy,
  };
}

function lookupExact(note: NoteScope, anchor: string): string | undefined {
  for (const key of [anchor.trim(), safeDecode(anchor).trim()]) {
    if (!key) {
      continue;
    }
    const found = note.exact.get(key) ?? note.lower.get(key.toLowerCase());
    if (found) {
      return found;
    }
  }
  return undefined;
}

function lookupFuzzy(note: NoteScope, anchor: string): string | undefined {
  const decoded = safeDecode(anchor);
  const variations = [
    anchor,
    decoded,
    anchor.replace(/-/g, " "),
    decoded.replace(/-/g, " "),
    anchor.toLowerCase(),
    decoded.toLowerCase(),
    anchor.toLowerCase().replace(/-/g, " "),
    decoded.toLowerCase().replace(/-/g, " "),
  ];
  for (const variation of variations) {
    const found = note.fuzzy.get(variation) ?? note.fuzzy.get(variation.toLowerCase());
    if (found) {
      return found;
    }
  }
  return undefined;
}

function fragmentTargetExists(scope: Document | HTMLElement, href: string): boolean {
  if (!href.startsWith("#") || href.startsWith("#^") || href.length < 2) {
    return false;
  }
  const id = safeDecode(href.slice(1));
  const owner = scope.nodeType === Node.DOCUMENT_NODE ? (scope as Document) : scope.ownerDocument;
  if (!owner || !id) {
    return false;
  }
  const found = owner.getElementById(id);
  if (!found) {
    return false;
  }
  return scope.nodeType === Node.DOCUMENT_NODE || scope.contains(found);
}

function sourcePath(el: Element): string {
  return el.closest("[data-path]")?.getAttribute("data-path") ?? "";
}

function retargetNoteLinks(doc: Document | HTMLDivElement, notes: NoteScope[], resolve?: LinkpathResolver) {
  const byPath = new Map<string, NoteScope>();
  for (const note of notes) {
    if (!byPath.has(note.path)) {
      byPath.set(note.path, note);
    }
  }

  doc.querySelectorAll("a.internal-link").forEach((node) => {
    const el = node as HTMLAnchorElement;
    const raw = el.dataset.href ?? "";
    if (!raw) {
      return;
    }
    const current = el.getAttribute("href") ?? "";
    if (fragmentTargetExists(doc, current)) {
      return;
    }

    const hash = raw.indexOf("#");
    const linkpath = (hash < 0 ? raw : raw.slice(0, hash)).trim();
    const anchor = (hash < 0 ? "" : raw.slice(hash + 1)).trim();
    if (anchor.startsWith("^")) {
      assignHref(el, raw.toLowerCase());
      return;
    }

    const source = sourcePath(el);
    const sourceNote = byPath.get(source);
    let target = sourceNote;
    if (linkpath) {
      const resolved = resolve?.(linkpath, source) ?? null;
      if (!resolved) {
        return;
      }
      target = byPath.get(resolved);
      if (!target) {
        return;
      }
    } else if (!sourceNote) {
      return;
    }
    if (!target) {
      return;
    }

    if (!anchor) {
      assignHref(el, `an://${target.startFlag}`);
      return;
    }
    const flag = lookupExact(target, anchor);
    if (flag) {
      assignHref(el, `an://${flag}`);
    }
  });

  doc.querySelectorAll("a[href^='#']").forEach((node) => {
    const el = node as HTMLAnchorElement;
    if (el.classList.contains("internal-link")) {
      return;
    }
    const href = el.getAttribute("href") ?? "";
    const anchor = href.slice(1);
    if (!anchor || anchor.startsWith("^")) {
      return;
    }
    const note = byPath.get(sourcePath(el));
    if (!note) {
      return;
    }
    const flag = lookupFuzzy(note, anchor);
    if (flag) {
      assignHref(el, `an://${flag}`);
    }
  });
}

function fixAnchorsGlobal(doc: Document | HTMLDivElement, dest: Map<string, string>, basename: string) {
  const lowerDest = convertMapKeysToLowercase(dest);

  doc.querySelectorAll("a.internal-link").forEach((node) => {
    const el = node as HTMLAnchorElement;
    const [title, anchor] = el.dataset.href?.split("#") ?? [];

    if (anchor?.startsWith("^")) {
      el.href = el.dataset.href?.toLowerCase() as string;
    }

    if (anchor?.length > 0) {
      if (title?.length > 0 && title != basename) {
        return;
      }

      const flag = dest.get(anchor) || lowerDest.get(anchor?.toLowerCase());
      if (flag && !anchor.startsWith("^")) {
        el.href = `an://${flag}`;
      }
    }
  });

  doc.querySelectorAll("a[href^='#']").forEach((node) => {
    const el = node as HTMLAnchorElement;
    const href = el.getAttribute("href");
    if (!href) return;

    const anchor = href.substring(1);
    if (!anchor) return;
    if (el.classList.contains("internal-link")) return;
    if (anchor.startsWith("^")) return;

    const variations = [
      anchor,
      safeDecode(anchor),
      anchor.replace(/-/g, " "),
      safeDecode(anchor).replace(/-/g, " "),
      anchor.toLowerCase(),
      safeDecode(anchor).toLowerCase(),
      anchor.toLowerCase().replace(/-/g, " "),
      safeDecode(anchor).toLowerCase().replace(/-/g, " "),
    ];

    let flag: string | undefined;
    for (const variation of variations) {
      flag = dest.get(variation) || lowerDest.get(variation.toLowerCase());
      if (flag) break;
    }

    if (flag) {
      el.href = `an://${flag}`;
    }
  });
}

export function fixAnchors(
  doc: Document | HTMLDivElement,
  dest: Map<string, string>,
  basename: string,
  resolve?: LinkpathResolver,
) {
  const roots = noteRoots(doc);
  if (roots.length === 0) {
    fixAnchorsGlobal(doc, dest, basename);
    return;
  }
  retargetNoteLinks(
    doc,
    roots.map((root, index) => indexNote(root, index)),
    resolve,
  );
}
