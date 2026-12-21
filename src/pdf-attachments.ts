import { readFile, stat } from "fs/promises";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { attachmentName, decodePdfUri, fileUrlToPath, mimeFromName } from "./file-links.ts";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

type FileLink = {
  uri: string;
  path: string;
};

function collectFileLinks(pdfDoc: PDFDocument): FileLink[] {
  const links: FileLink[] = [];
  const seen = new Set<string>();
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) {
      continue;
    }
    for (let idx = 0; idx < annots.size(); idx++) {
      try {
        const annotation = annots.lookup(idx, PDFDict);
        if (annotation.get(PDFName.of("Subtype"))?.toString() !== "/Link") {
          continue;
        }
        const action = annotation.lookup(PDFName.of("A"), PDFDict);
        if (!action || action.get(PDFName.of("S"))?.toString() !== "/URI") {
          continue;
        }
        const uri = decodePdfUri(action.get(PDFName.of("URI"))?.toString() ?? "");
        const path = fileUrlToPath(uri);
        if (!path || seen.has(path)) {
          continue;
        }
        seen.add(path);
        links.push({ uri, path });
      } catch (err) {
        console.error(err);
      }
    }
  }
  return links;
}

function rewriteAttachmentLinks(pdfDoc: PDFDocument, namesByPath: Map<string, string>) {
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) {
      continue;
    }
    for (let idx = 0; idx < annots.size(); idx++) {
      try {
        const annotation = annots.lookup(idx, PDFDict);
        if (annotation.get(PDFName.of("Subtype"))?.toString() !== "/Link") {
          continue;
        }
        const action = annotation.lookup(PDFName.of("A"), PDFDict);
        if (!action || action.get(PDFName.of("S"))?.toString() !== "/URI") {
          continue;
        }
        const uri = decodePdfUri(action.get(PDFName.of("URI"))?.toString() ?? "");
        const path = fileUrlToPath(uri);
        const name = path ? namesByPath.get(path) : undefined;
        if (!name) {
          continue;
        }
        annotation.set(
          PDFName.of("A"),
          pdfDoc.context.obj({
            Type: "Action",
            S: "GoToE",
            T: {
              R: "C",
              N: PDFString.of(name),
            },
          }),
        );
      } catch (err) {
        console.error(err);
      }
    }
  }
}

export async function embedLocalFileAttachments(
  data: Uint8Array,
): Promise<{ data: Uint8Array; skipped: number }> {
  const pdfDoc = await PDFDocument.load(data);
  const links = collectFileLinks(pdfDoc);
  if (!links.length) {
    return { data, skipped: 0 };
  }

  const used = new Set<string>();
  const namesByPath = new Map<string, string>();
  let total = 0;
  const skipped: string[] = [];

  for (const link of links) {
    try {
      const info = await stat(link.path);
      if (!info.isFile()) {
        skipped.push(link.path);
        continue;
      }
      if (info.size > MAX_FILE_BYTES || total + info.size > MAX_TOTAL_BYTES) {
        skipped.push(link.path);
        continue;
      }
      const bytes = await readFile(link.path);
      const name = attachmentName(link.path, used);
      await pdfDoc.attach(bytes, name, {
        mimeType: mimeFromName(name),
        description: link.path,
      });
      namesByPath.set(link.path, name);
      total += info.size;
    } catch {
      skipped.push(link.path);
    }
  }

  if (namesByPath.size) {
    rewriteAttachmentLinks(pdfDoc, namesByPath);
  }
  return { data: await pdfDoc.save(), skipped: skipped.length };
}
