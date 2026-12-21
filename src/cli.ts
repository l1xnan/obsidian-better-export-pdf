import * as electron from "electron";
import { MarkdownView, Notice, TFile, requireApiVersion, type CliData } from "obsidian";
import path from "path";
import { externalRealPath, siblingPdfPath } from "./external-file";
import type BetterExportPdfPlugin from "./main";
import type { ExportConfigType } from "./modal";
import { embedLocalFileAttachments } from "./pdf-attachments";
import { editPDF, makePrintOptions, writePdfFile } from "./pdf";
import { fixDocV2, noteLinkResolver, printFilesInHiddenWindow, printToPdf, renderMarkdownV2 } from "./render";
import { getHeadingTree, safeParseInt } from "./utils";
const fs = require("fs").promises;

function vaultBase(plugin: BetterExportPdfPlugin): string {
  // @ts-ignore
  return plugin.app.vault.adapter.basePath as string;
}

function cliConfig(plugin: BetterExportPdfPlugin, open: boolean): ExportConfigType & BetterExportPdfPlugin["settings"] {
  return {
    pageSize: "A4",
    marginType: "1",
    showTitle: plugin.settings.showTitle ?? true,
    open,
    scale: 100,
    landscape: false,
    marginTop: "10",
    marginBottom: "10",
    marginLeft: "10",
    marginRight: "10",
    displayHeader: plugin.settings.displayHeader ?? true,
    displayFooter: plugin.settings.displayHeader ?? true,
    cssSnippet: "0",
    ...plugin.settings,
    ...(plugin.settings.prevConfig ?? {}),
    open,
  };
}

function resolveFile(plugin: BetterExportPdfPlugin, fileParam?: string): TFile | string {
  if (!fileParam) {
    const file = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file;
    if (!file) {
      return "Error: no active note. Pass file=<vault path>.";
    }
    return file;
  }
  const abstract = plugin.app.vault.getAbstractFileByPath(fileParam);
  if (!(abstract instanceof TFile)) {
    return `Error: file not found: ${fileParam}`;
  }
  return abstract;
}

function resolveOutput(plugin: BetterExportPdfPlugin, file: TFile, pathParam?: string): string {
  const base = vaultBase(plugin);
  if (!pathParam) {
    const real = externalRealPath(file);
    if (real) {
      return siblingPdfPath(real, file.basename, "");
    }
    const directory = path.posix.dirname(file.path);
    const name = `${file.basename}.pdf`;
    return path.join(base, directory === "." ? "" : directory, name);
  }
  if (path.isAbsolute(pathParam)) {
    return pathParam;
  }
  return path.join(base, pathParam);
}

export async function exportNoteFromCli(plugin: BetterExportPdfPlugin, params: CliData): Promise<string> {
  const file = resolveFile(plugin, params.file);
  if (typeof file === "string") {
    return file;
  }

  const outputFile = resolveOutput(plugin, file, params.path);
  const config = cliConfig(plugin, params.open === "true");
  if (plugin.settings.version === "1") {
    return "Error: v1 exports from the dialog. Choose v2 or v3 beta in settings.";
  }
  let cleanup = () => {};

  try {
    await fs.mkdir(path.dirname(outputFile), { recursive: true });
    const printed =
      plugin.settings.version === "3"
        ? await printFilesInHiddenWindow({
            app: plugin.app,
            files: [file],
            config,
            options: {
              ...makePrintOptions(config, plugin.app.metadataCache.getFileCache(file)?.frontmatter),
              filepath: outputFile,
            },
          })
        : await (async () => {
            const rendered = await renderMarkdownV2({ app: plugin.app, file, config });
            cleanup = rendered.cleanup ?? (() => {});
            fixDocV2(rendered.doc, rendered.file.basename, noteLinkResolver(plugin.app));
            await printToPdf(rendered.doc, {
              ...makePrintOptions(config, rendered.frontMatter),
              filepath: outputFile,
            });
            return { headings: getHeadingTree(rendered.doc), frontMatter: rendered.frontMatter };
          })();

    let data: Uint8Array = await fs.readFile(outputFile);
    data = await editPDF(data, {
      headings: printed.headings,
      frontMatter: printed.frontMatter,
      displayMetadata: config.displayMetadata,
      maxLevel: safeParseInt(config.maxLevel, 6),
    });
    if (plugin.settings.embedLocalFileAttachments) {
      const embedded = await embedLocalFileAttachments(data);
      data = embedded.data;
      if (embedded.skipped) {
        new Notice(`有 ${embedded.skipped} 个本地链接未能嵌入 PDF 附件`);
      }
    }
    const writeError = await writePdfFile(outputFile, data);
    if (writeError) {
      return `Error: ${writeError}`;
    }
    if (config.open) {
      // @ts-ignore
      electron.remote.shell.openPath(outputFile);
    }
    new Notice(`Exported ${outputFile}`);
    return outputFile;
  } catch (error) {
    console.error(error);
    const message = `导出 PDF 失败：${(error as Error)?.message ?? error}`;
    new Notice(message);
    return `Error: ${message}`;
  } finally {
    cleanup();
  }
}

export function registerExportCli(plugin: BetterExportPdfPlugin) {
  if (!requireApiVersion("1.12.2") || typeof plugin.registerCliHandler !== "function") {
    return;
  }
  plugin.registerCliHandler(
    "better-export-pdf",
    "Export a note to PDF with the engine selected in settings. v3 beta uses the hidden window. v1 is dialog-only.",
    {
      file: {
        description: "Vault-relative note path. Defaults to the active note.",
      },
      path: {
        description: "Output PDF path. Absolute, or relative to the vault. Defaults to a PDF beside the note.",
      },
      open: {
        description: "Open the PDF after export.",
      },
    },
    (params) => exportNoteFromCli(plugin, params),
  );
}
