import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Window } from "happy-dom";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { applyInternalLinkPages, destPages, markExternalLinksNewWindow, sameDestPages } from "../src/print-links.ts";

let dom: Window;

beforeEach(() => {
  dom = new Window();
  globalThis.document = dom.document as unknown as Document;
});

afterEach(async () => {
  await dom.happyDOM.close();
});

test("destination pages are 1-based", () => {
  assert.deepEqual(destPages({ "h2-0": [0, 700], "h2-1": [2, 640] }), { "h2-0": 1, "h2-1": 3 });
});

test("resolved internal links get a page number", () => {
  document.body.innerHTML = `<p><a href="an://h2-1">Section</a> and <a href="https://example.com">out</a></p>`;
  applyInternalLinkPages(document, { "h2-1": 4 });
  const mark = document.querySelector(".bep-link-page");
  assert.equal(mark?.textContent, " (p. 4)");
  applyInternalLinkPages(document, { "h2-1": 5 });
  assert.equal(document.querySelectorAll(".bep-link-page").length, 1);
  assert.equal(document.querySelector(".bep-link-page")?.textContent, " (p. 5)");
});

test("unresolved internal links stay unchanged", () => {
  document.body.innerHTML = `<p><a href="an://missing">Gone</a></p>`;
  applyInternalLinkPages(document, { "h2-1": 2 });
  assert.equal(document.querySelector(".bep-link-page"), null);
});

test("page maps compare by count and destinations", () => {
  assert.equal(sameDestPages({ pages: { a: 1 }, pageCount: 2 }, { pages: { a: 1 }, pageCount: 2 }), true);
  assert.equal(sameDestPages({ pages: { a: 1 }, pageCount: 2 }, { pages: { a: 2 }, pageCount: 2 }), false);
});

test("external URI links can ask for a new window", async () => {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage();
  const link = pdfDoc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [0, 0, 10, 10],
    A: { S: "URI", URI: PDFString.of("https://example.com") },
  });
  const linkRef = pdfDoc.context.register(link);
  page.node.set(PDFName.of("Annots"), pdfDoc.context.obj([linkRef]));

  markExternalLinksNewWindow(pdfDoc);

  const annot = page.node.Annots()?.lookup(0, PDFDict);
  const action = annot?.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action?.get(PDFName.of("NewWindow"))?.toString(), "true");
});
