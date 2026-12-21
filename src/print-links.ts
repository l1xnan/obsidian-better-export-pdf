import { PDFDict, PDFDocument, PDFName } from "pdf-lib";

export const LINK_PAGE_CLASS = "bep-link-page";

export type DestPages = Record<string, number>;

/** Convert 0-based destination pages from print anchors into 1-based page numbers. */
export function destPages(positions: Record<string, number[]>): DestPages {
  const pages: DestPages = {};
  for (const [key, value] of Object.entries(positions)) {
    pages[key] = (value?.[0] ?? 0) + 1;
  }
  return pages;
}

function internalLinkFlag(href: string): string | null {
  const match = /^an:\/\/(.+)$/.exec(href);
  return match?.[1] ?? null;
}

/** Insert or update the printed page number after each resolved internal link. */
export function applyInternalLinkPages(root: ParentNode, pages: DestPages) {
  root.querySelectorAll("a").forEach((node) => {
    const el = node as HTMLAnchorElement;
    const flag = internalLinkFlag(el.getAttribute("href") ?? "");
    if (!flag) {
      return;
    }
    const page = pages[flag];
    if (!page) {
      return;
    }
    const owner = el.ownerDocument;
    let mark = el.nextElementSibling;
    if (!mark || !mark.classList.contains(LINK_PAGE_CLASS)) {
      mark = owner.createElement("span");
      mark.className = LINK_PAGE_CLASS;
      el.after(mark);
    }
    mark.textContent = ` (p. ${page})`;
  });
}

export function sameDestPages(
  left: { pages: DestPages; pageCount: number },
  right: { pages: DestPages; pageCount: number },
) {
  return left.pageCount === right.pageCount && JSON.stringify(left.pages) === JSON.stringify(right.pages);
}

function decodePdfUri(value: string) {
  if (value.startsWith("(") && value.endsWith(")")) {
    return value.slice(1, -1).replace(/\\([()\\])/g, "$1");
  }
  return value;
}

function isExternalUri(uri: string) {
  return /^(https?:|mailto:)/i.test(uri);
}

export function markExternalLinksNewWindow(pdfDoc: PDFDocument) {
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
        if (isExternalUri(uri)) {
          action.set(PDFName.of("NewWindow"), pdfDoc.context.obj(true));
        }
      } catch (err) {
        console.error(err);
      }
    }
  }
}
