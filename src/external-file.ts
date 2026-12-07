import path from "path";

const FILE_PREFIX = "file:";

type ExternalCandidate = {
  path: string;
  getRealPath?: () => string;
};

/** Obsidian stores a note opened from outside the vault as `file:` plus its disk path. */
export function externalRealPath(file: ExternalCandidate): string | null {
  if (!file.path.startsWith(FILE_PREFIX)) {
    return null;
  }
  if (typeof file.getRealPath === "function") {
    try {
      const real = file.getRealPath();
      if (real) {
        return real;
      }
    } catch {
      // The prefix still names the file on disk.
    }
  }
  return file.path.slice(FILE_PREFIX.length);
}

/** A path fragment safe to use in a Windows file name and in an HTML id. */
export function safeFileSlug(filePath: string): string {
  const raw = filePath.startsWith(FILE_PREFIX) ? filePath.slice(FILE_PREFIX.length) : filePath;
  const slug = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return slug.slice(-80) || "note";
}

export function siblingPdfPath(realPath: string, stem: string, stamp: string): string {
  return path.join(path.dirname(realPath), `${stem}${stamp}.pdf`);
}
