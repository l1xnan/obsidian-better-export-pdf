import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Window } from "happy-dom";
import { fixAnchors, modifyDest, type LinkpathResolver } from "../src/note-links.ts";

/**
 * Exercises the merged-document path used by v1 sections, v2 preview roots,
 * and the v3 hidden window: print anchors first, then per-note link retargeting.
 */

let dom: Window;

const resolveLink: LinkpathResolver = (linkpath) => {
  if (linkpath === "A" || linkpath === "A.md") return "A.md";
  if (linkpath === "B" || linkpath === "B.md") return "B.md";
  if (linkpath === "C") return "C.md";
  return null;
};

beforeEach(() => {
  dom = new Window();
  globalThis.document = dom.document as unknown as Document;
  globalThis.Node = dom.Node as unknown as typeof Node;
  globalThis.HTMLElement = dom.HTMLElement as unknown as typeof HTMLElement;
});

afterEach(async () => {
  await dom.happyDOM.close();
});

function heading(text: string, tag = "h2"): HTMLElement {
  const el = document.createElement(tag);
  el.dataset.heading = text;
  el.textContent = text;
  return el;
}

function internalLink(dataHref: string, href = ""): HTMLAnchorElement {
  const el = document.createElement("a");
  el.className = "internal-link";
  el.dataset.href = dataHref;
  if (href) {
    el.setAttribute("href", href);
  }
  return el;
}

function note(path: string, ...children: Node[]): HTMLElement {
  const root = document.createElement("div");
  root.className = "markdown-preview-view";
  root.dataset.path = path;
  for (const child of children) {
    root.appendChild(child);
  }
  return root;
}

function retarget(root: HTMLElement) {
  if (!root.isConnected) {
    document.body.append(root);
  }
  const dest = modifyDest(root);
  fixAnchors(root, dest, "Toc", resolveLink);
  return root;
}

function headingFlag(el: Element): string {
  const href = el.querySelector("a.md-print-anchor")?.getAttribute("href") ?? "";
  const match = /^af:\/\/(.+)$/.exec(href);
  assert.ok(match, `heading is missing a print anchor: ${el.textContent}`);
  return match[1];
}

function hrefOf(el: HTMLAnchorElement): string {
  return el.getAttribute("href") ?? "";
}

test("same heading text in two notes stays inside the named note", () => {
  const headingA = heading("简介");
  const sameNote = internalLink("#简介");
  const toB = internalLink("B#简介");
  const noteA = note("A.md", headingA, sameNote, toB);

  const headingB = heading("简介");
  const toA = internalLink("A#简介");
  const noteB = note("B.md", headingB, toA);

  const merged = document.createElement("div");
  merged.className = "print";
  merged.append(noteA, noteB);
  retarget(merged);

  assert.equal(hrefOf(sameNote), `an://${headingFlag(headingA)}`);
  assert.equal(hrefOf(toB), `an://${headingFlag(headingB)}`);
  assert.equal(hrefOf(toA), `an://${headingFlag(headingA)}`);
  assert.notEqual(headingFlag(headingA), headingFlag(headingB));
});

test("a note link lands on that note's start anchor, not a same-named heading", () => {
  const headingB = heading("B");
  const toNote = internalLink("B");
  const merged = document.createElement("div");
  merged.append(note("A.md", toNote), note("B.md", headingB));
  retarget(merged);

  const start = merged.querySelector("[data-path='B.md']")?.getAttribute("data-bep-note-anchor");
  assert.ok(start);
  assert.equal(hrefOf(toNote), `an://${start}`);
  assert.notEqual(start, headingFlag(headingB));
});

test("a missing heading and a note outside the pdf are left unlinked", () => {
  const missing = internalLink("B#没有");
  const outside = internalLink("C#简介");
  const merged = document.createElement("div");
  merged.append(note("A.md", missing, outside), note("B.md", heading("简介")));
  retarget(merged);

  assert.equal(hrefOf(missing), "");
  assert.equal(hrefOf(outside), "");
});

test("an existing in-document fragment on a toc link is kept", () => {
  const target = document.createElement("h1");
  target.id = "note-b";
  target.textContent = "B";
  const tocLink = internalLink("B#章节", "#note-b");
  const merged = document.createElement("div");
  merged.append(note("Toc.md", tocLink), note("B.md", target, heading("章节")));
  retarget(merged);

  assert.equal(hrefOf(tocLink), "#note-b");
});

test("wikilink heading match is exact or case-insensitive, not dash-normalized", () => {
  const dashed = heading("A-B");
  const intro = heading("Intro");
  const dashLink = internalLink("B#A B");
  const exactDash = internalLink("B#A-B");
  const caseLink = internalLink("B#intro");
  const merged = document.createElement("div");
  merged.append(note("A.md", dashLink, exactDash, caseLink), note("B.md", dashed, intro));
  retarget(merged);

  assert.equal(hrefOf(dashLink), "");
  assert.equal(hrefOf(exactDash), `an://${headingFlag(dashed)}`);
  assert.equal(hrefOf(caseLink), `an://${headingFlag(intro)}`);
});

test("a block reference is not turned into an internal heading jump", () => {
  const blockLink = internalLink("B#^AbC");
  const merged = document.createElement("div");
  merged.append(note("A.md", blockLink), note("B.md", heading("简介")));
  retarget(merged);

  assert.equal(hrefOf(blockLink), "b#^abc");
  assert.equal(hrefOf(blockLink).startsWith("an://"), false);
});

test("a markdown fragment link stays in the note that contains it", () => {
  const headingA = heading("简介");
  const headingB = heading("简介");
  const markdown = document.createElement("a");
  markdown.setAttribute("href", "#简介");
  markdown.textContent = "简介";
  const merged = document.createElement("div");
  merged.append(note("A.md", headingA, markdown), note("B.md", headingB));
  retarget(merged);

  assert.equal(hrefOf(markdown), `an://${headingFlag(headingA)}`);
});

test("two identical headings in one note keep the later destination", () => {
  const first = heading("简介");
  const second = heading("简介");
  const link = internalLink("#简介");
  const merged = document.createElement("div");
  merged.append(note("A.md", first, second, link));
  retarget(merged);

  assert.equal(hrefOf(link), `an://${headingFlag(second)}`);
});

test("v1 sections under a parent path do not inherit that parent's headings", () => {
  const headingA = heading("简介");
  const headingB = heading("简介");
  const link = internalLink("#简介");
  const sectionA = document.createElement("section");
  sectionA.dataset.path = "A.md";
  sectionA.append(headingA);
  const sectionB = document.createElement("section");
  sectionB.dataset.path = "B.md";
  sectionB.append(headingB, link);
  const outer = document.createElement("div");
  outer.className = "markdown-preview-view";
  outer.dataset.path = "Toc.md";
  outer.append(sectionA, sectionB);

  retarget(outer);

  assert.equal(hrefOf(link), `an://${headingFlag(headingB)}`);
});
