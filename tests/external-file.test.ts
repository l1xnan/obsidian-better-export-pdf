import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { externalRealPath, safeFileSlug, siblingPdfPath } from "../src/external-file.ts";

test("a vault path is not an external file", () => {
  assert.equal(externalRealPath({ path: "folder/note.md" }), null);
});

test("file: prefix is the disk path", () => {
  assert.equal(externalRealPath({ path: "file:C:/Notes/a.md" }), "C:/Notes/a.md");
});

test("getRealPath is preferred over the prefix", () => {
  assert.equal(
    externalRealPath({ path: "file:C:/Notes/a.md", getRealPath: () => "D:\\real\\a.md" }),
    "D:\\real\\a.md",
  );
});

test("slug can be used as a Windows file name", () => {
  const slug = safeFileSlug("file:C:/Users/a/note.md");
  assert.equal(/[<>:"/\\|?*]/.test(slug), false);
  assert.match(slug, /note\.md$/);
});

test("pdf beside an external note uses that note's directory", () => {
  assert.equal(siblingPdfPath("C:/Users/a/note.md", "note", ""), path.join("C:/Users/a", "note.pdf"));
  assert.equal(siblingPdfPath("C:/Users/a/note.md", "note", "-1"), path.join("C:/Users/a", "note-1.pdf"));
});
