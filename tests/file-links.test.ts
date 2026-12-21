import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { attachmentName, fileUrlToPath, normalizeFileHref, normalizeFileLinks } from "../src/file-links.ts";
import { embedLocalFileAttachments } from "../src/pdf-attachments.ts";

let dom: Window;

beforeEach(() => {
  dom = new Window();
  globalThis.document = dom.document as unknown as Document;
});

afterEach(async () => {
  await dom.happyDOM.close();
});

test("file links turn backslashes into slashes", () => {
  assert.equal(normalizeFileHref("file:///D:\\Notes\\a.pdf"), "file:///D:/Notes/a.pdf");
  assert.equal(normalizeFileHref("file:///D:/Notes/a%5Cb.pdf"), "file:///D:/Notes/a/b.pdf");
  assert.equal(normalizeFileHref("https://example.com"), "https://example.com");
});

test("normalizeFileLinks rewrites only file anchors", () => {
  document.body.innerHTML = `<a href="file:///D:\\Notes\\a.pdf">a</a><a href="https://example.com">b</a>`;
  normalizeFileLinks(document);
  const links = [...document.querySelectorAll("a")].map((el) => el.getAttribute("href"));
  assert.deepEqual(links, ["file:///D:/Notes/a.pdf", "https://example.com"]);
});

test("file URLs become local paths", () => {
  assert.equal(fileUrlToPath("file:///D:/Notes/a.pdf"), "D:/Notes/a.pdf");
  assert.equal(fileUrlToPath("file:///D:/Notes/a%20b.pdf"), "D:/Notes/a b.pdf");
});

test("attachment names stay unique", () => {
  const used = new Set<string>();
  assert.equal(attachmentName("D:/one/guide.pdf", used), "guide.pdf");
  assert.equal(attachmentName("D:/two/guide.pdf", used), "two_guide.pdf");
  assert.equal(attachmentName("D:/two/guide.pdf", used), "two_guide.pdf-2");
});

test("embedLocalFileAttachments attaches a linked local file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bep-attach-"));
  const filePath = path.join(dir, "note.pdf");
  await writeFile(filePath, "attachment-bytes");

  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage();
  const link = pdfDoc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [0, 0, 10, 10],
    A: { S: "URI", URI: PDFString.of(pathToFileURL(filePath).href) },
  });
  page.node.set(PDFName.of("Annots"), pdfDoc.context.obj([pdfDoc.context.register(link)]));
  const embedded = await embedLocalFileAttachments(await pdfDoc.save());
  assert.equal(embedded.skipped, 0);

  const loaded = await PDFDocument.load(embedded.data);
  const names = loaded.catalog.lookup(PDFName.of("Names"), PDFDict);
  assert.ok(names);
  const annot = loaded.getPages()[0].node.Annots()?.lookup(0, PDFDict);
  const action = annot?.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action?.get(PDFName.of("S"))?.toString(), "/GoToE");
});
