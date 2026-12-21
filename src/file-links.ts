const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  zip: "application/zip",
};

export function normalizeFileHref(href: string): string {
  if (!/^file:/i.test(href)) {
    return href;
  }
  return href.replace(/%5C/gi, "/").replace(/\\/g, "/");
}

export function normalizeFileLinks(root: ParentNode) {
  root.querySelectorAll("a[href]").forEach((node) => {
    const el = node as HTMLAnchorElement;
    const href = el.getAttribute("href") ?? "";
    if (!/^file:/i.test(href)) {
      return;
    }
    el.setAttribute("href", normalizeFileHref(href));
  });
}

export function decodePdfUri(value: string) {
  if (value.startsWith("(") && value.endsWith(")")) {
    return value.slice(1, -1).replace(/\\([()\\])/g, "$1");
  }
  return value;
}

export function fileUrlToPath(uri: string): string | null {
  const normalized = normalizeFileHref(uri.trim());
  if (!/^file:/i.test(normalized)) {
    return null;
  }
  try {
    const url = new URL(normalized);
    let pathname = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    if (url.hostname && url.hostname !== "localhost") {
      return `//${url.hostname}${pathname}`;
    }
    return pathname;
  } catch {
    return null;
  }
}

export function mimeFromName(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function attachmentName(filePath: string, used: Set<string>) {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  const base = parts[parts.length - 1] || "attachment";
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const fallback = parts.slice(-2).join("_") || base;
  if (!used.has(fallback)) {
    used.add(fallback);
    return fallback;
  }
  let index = 2;
  let candidate = `${fallback}-${index}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${fallback}-${index}`;
  }
  used.add(candidate);
  return candidate;
}
