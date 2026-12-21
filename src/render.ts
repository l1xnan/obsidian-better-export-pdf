import { App, Component, type FrontMatterCache, MarkdownRenderer, MarkdownView, Notice, TFile } from "obsidian";
import { readFile } from "fs/promises";
import { applyInternalLinkPages, sameDestPages } from "./print-links";
import { readInternalLinkPages } from "./pdf";
import { externalRealPath, safeFileSlug } from "./external-file";
import type { ExportConfigType } from "./modal";
import {
  applyLightVars,
  copyAttributes,
  fixAnchors,
  getHeadingTree,
  modifyDest,
  sleep,
  type LinkpathResolver,
  type TreeNode,
} from "./utils";
import * as electron from "electron";

export function getAllStyles() {
  const cssTexts: string[] = [];

  Array.from(document.styleSheets).forEach((sheet) => {
    // @ts-ignore
    const id = sheet.ownerNode?.id;

    // <style id="svelte-xxx" ignore
    if (id?.startsWith("svelte-")) {
      return;
    }
    // @ts-ignore
    const href = sheet.ownerNode?.href;

    const division = `/* ----------${id ? `id:${id}` : href ? `href:${href}` : ""}---------- */`;

    cssTexts.push(division);

    try {
      Array.from(sheet?.cssRules ?? []).forEach((rule) => {
        cssTexts.push(rule.cssText);
      });
    } catch (error) {
      console.error(error);
    }
  });

  cssTexts.push(...getPatchStyle());
  return cssTexts;
}

const CSS_PATCH = `
/* ---------- css patch ---------- */

body {
  overflow: auto !important;
}
@media print {
  .print .markdown-preview-view {
    height: auto !important;
  }
  .md-print-anchor, .blockid {
    white-space: pre !important;
    border-left: none !important;
    border-right: none !important;
    border-top: none !important;
    border-bottom: none !important;
    display: inline-block !important;
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    right: 0 !important;
    outline: 0 !important;
    background: 0 0 !important;
    text-decoration: initial !important;
    text-shadow: initial !important;
  }
}
@media print {
  table {
    break-inside: auto;
  }
  tr {
    break-inside: avoid;
    break-after: auto;
  }
}

img.__canvas__ {
  width: 100% !important;
  height: 100% !important;
}
`;

export function getPatchStyle() {
  return [CSS_PATCH, ...getPrintStyle()];
}

export function getPrintStyle() {
  const cssTexts: string[] = [];
  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      const cssRules = sheet?.cssRules ?? [];
      Array.from(cssRules).forEach((rule) => {
        if (rule.constructor.name == "CSSMediaRule") {
          if ((rule as CSSMediaRule).conditionText === "print") {
            const res = rule.cssText.replace(/@media print\s*\{(.+)\}/gms, "$1");
            cssTexts.push(res);
          }
        }
      });
    } catch (error) {
      console.error(error);
    }
  });
  return cssTexts;
}

export function generateDocId(n: number) {
  return Array.from({ length: n }, () => ((16 * Math.random()) | 0).toString(16)).join("");
}


export function noteLinkResolver(app: App): LinkpathResolver {
  return (linkpath, sourcePath) => app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path ?? null;
}

let printRootSeq = 0;

async function readNote(app: App, file: TFile): Promise<string> {
  try {
    return await app.vault.cachedRead(file);
  } catch (error) {
    const real = externalRealPath(file);
    if (!real) {
      throw error;
    }
    return await readFile(real, "utf8");
  }
}

export function getFrontMatter(app: App, file: TFile) {
  const cache = app.metadataCache.getFileCache(file);
  return cache?.frontmatter ?? {};
}

/** Title Chromium copies into header/footer `<span class="title">`. */
export function pdfDocumentTitle(frontMatter: { title?: unknown } | undefined, basename: string) {
  const title = frontMatter?.title;
  return typeof title === "string" && title.trim() ? title : basename;
}

export type ParamType = {
  app: App;
  file: TFile;
  config?: ExportConfigType;
  extra?: {
    title?: string;
    file: TFile;
    id?: string;
  };
  cleanup?: () => void;
};

// 逆向Obdian官方打印函数
export async function renderMarkdown({ app, file, config, extra }: ParamType) {
  const startTime = new Date().getTime();

  const ws = app.workspace;
  // if (ws.getActiveFile()?.path != file.path) {
  //   const leaf = ws.getLeaf(true);
  //   console.debug(file, leaf);
  //   await leaf.openFile(file);
  // }
  // const view = ws.getActiveViewOfType(MarkdownView) as MarkdownView;

  const leaf = ws.getLeaf(true);
  await leaf.openFile(file);
  const view = leaf.view as MarkdownView;
  const data = await readNote(app, file);
  if (!data) {
    new Notice("data is empty!");
  }

  const frontMatter = getFrontMatter(app, file);

  const cssclasses = [];
  for (const [key, val] of Object.entries(frontMatter)) {
    if (key.toLowerCase() == "cssclass" || key.toLowerCase() == "cssclasses") {
      if (Array.isArray(val)) {
        cssclasses.push(...val);
      } else {
        cssclasses.push(val);
      }
    }
  }

  const comp = new Component();
  comp.load();

  const printEl = document.body.createDiv("print theme-light");
  applyLightVars(printEl);
  const viewEl = printEl.createDiv({
    cls: "markdown-preview-view markdown-rendered" + cssclasses.join(" "),
  });
  viewEl.dataset.path = file.path;

  // @ts-ignore
  viewEl.toggleClass("rtl", app.vault.getConfig("rightToLeft"));
  // @ts-ignore
  viewEl.toggleClass("show-properties", "hidden" !== app.vault.getConfig("propertiesInDocument"));

  const title = extra?.title ?? frontMatter?.title ?? file.basename;
  viewEl.createEl("h1", { text: title }, (e) => {
    e.addClass("__title__");
    e.style.display = config?.showTitle ? "block" : "none";
    e.id = extra?.id ?? "";
  });

  const cache = app.metadataCache.getFileCache(file);

  // const lines = data?.split("\n") ?? [];
  // Object.entries(cache?.blocks ?? {}).forEach(([key, c]) => {
  //   const idx = c.position.end.line;
  //   lines[idx] = `<span id="^${key}" class="blockid"></span>\n` + lines[idx];
  // });

  const blocks = new Map(Object.entries(cache?.blocks ?? {}));
  const lines = (data?.split("\n") ?? []).map((line, i) => {
    for (const {
      id,
      position: { start, end },
    } of blocks.values()) {
      const blockid = `^${id}`;
      if (line.includes(blockid) && i >= start.line && i <= end.line) {
        blocks.delete(id);
        return line.replace(blockid, `<span id="${blockid}" class="blockid"></span> ${blockid}`);
      }
    }
    return line;
  });

  [...blocks.values()].forEach(({ id, position: { start, end } }) => {
    const idx = start.line;
    lines[idx] = `<span id="^${id}" class="blockid"></span>\n\n` + lines[idx];
  });

  const fragment = {
    children: undefined,
    appendChild(e: DocumentFragment) {
      this.children = e?.children;
      throw new Error("exit");
    },
  } as unknown as HTMLElement;

  const promises: Promise<unknown>[] = [];
  try {
    // `render` converts Markdown to HTML, and then it undergoes postProcess handling.
    // Here, postProcess handling is not needed.When passed as a fragment, it converts to HTML correctly,
    // but errors occur during recent postProcess handling, thus achieving the goal of avoiding postProcess handling.
    await MarkdownRenderer.render(app, lines.join("\n"), fragment, file.path, comp);
  } catch (error) {
    /* empty */
  }

  const el = createFragment();
  Array.from(fragment.children).forEach((item) => {
    el.createDiv({}, (t) => {
      return t.appendChild(item);
    });
  });

  viewEl.appendChild(el);

  // @ts-ignore
  // (app: App: param: T) => T
  // MarkdownPostProcessorContext
  await MarkdownRenderer.postProcess(app, {
    docId: generateDocId(16),
    sourcePath: file.path,
    frontmatter: {},
    promises,
    addChild: function (e: Component) {
      return comp.addChild(e);
    },
    getSectionInfo: function () {
      return null;
    },
    containerEl: viewEl,
    el: viewEl,
    displayMode: true,
  });
  await Promise.all(promises);

  printEl.findAll("a.internal-link").forEach((el: HTMLAnchorElement) => {
    const [title, anchor] = el.dataset.href?.split("#") ?? [];

    if ((!title || title?.length == 0 || title == file.basename) && anchor?.startsWith("^")) {
      return;
    }

    el.removeAttribute("href");
  });
  try {
    await fixWaitRender(data, viewEl);
  } catch (error) {
    console.warn("wait timeout");
  }

  fixCanvasToImage(viewEl);

  const doc = document.implementation.createHTMLDocument("document");
  doc.body.appendChild(printEl.cloneNode(true));

  printEl.detach();
  comp.unload();
  printEl.remove();
  doc.title = title;
  leaf.detach();
  console.debug(`md render time:${new Date().getTime() - startTime}ms`);
  return { doc, frontMatter, file };
}

export async function renderMarkdownV2({ app, file, config, extra }: ParamType) {
  const startTime = new Date().getTime();

  const data = await readNote(app, file);
  if (!data) {
    new Notice(`${file} content is empty!`);
  }

  const comp = new Component();
  comp.load();

  const printEl = document.body.createDiv({
    cls: "print theme-light",
    attr: {
      id: `bep-${printRootSeq++}-${safeFileSlug(file.path)}`,
    },
  });
  applyLightVars(printEl);
  const { viewEl, frontMatter } = createViewEl({ app, file, extra, config, printEl });

  const markdown = modifyMarkdown({ app, file, data });

  await renderHtml({ app, markdown, file, comp, viewEl });

  const cleanup = () => {
    printEl.detach();
    comp.unload();
    printEl.remove();
  };
  console.debug(`md render time:${new Date().getTime() - startTime}ms`);

  return { doc: printEl, frontMatter, file, cleanup };
}

export function createViewEl({
  app,
  file,
  printEl,
  extra,
  config,
}: {
  app: App;
  file: TFile;
  printEl: HTMLDivElement;
  extra: { title?: string; file?: TFile; id?: string } | undefined;
  config?: ExportConfigType;
}) {
  const frontMatter = getFrontMatter(app, file);

  const viewEl = printEl.createDiv({ cls: "markdown-preview-view markdown-rendered" });
  viewEl.dataset.path = file.path;

  const cssclasses = getCssclasses(frontMatter);
  viewEl.addClasses(cssclasses);

  // @ts-ignore
  // 设置阅读方向和属性显示
  viewEl.toggleClass("rtl", app.vault.getConfig("rightToLeft"));
  // @ts-ignore
  viewEl.toggleClass("show-properties", "hidden" !== app.vault.getConfig("propertiesInDocument"));

  const title = extra?.title ?? frontMatter?.title ?? file.basename;
  viewEl.createEl("h1", { text: title }, (e) => {
    e.addClass("__title__");
    e.style.display = config?.showTitle ? "block" : "none";
    e.id = extra?.id ?? "";
  });
  return { viewEl, frontMatter };
}

// 添加块ID
export function modifyMarkdown({ app, file, data }: { app: App; file: TFile; data: string }) {
  const cache = app.metadataCache.getFileCache(file);

  const blocks = new Map(Object.entries(cache?.blocks ?? {}));
  const lines = (data?.split("\n") ?? []).map((line, i) => {
    for (const {
      id,
      position: { start, end },
    } of blocks.values()) {
      const blockid = `^${id}`;
      if (line.includes(blockid) && i >= start.line && i <= end.line) {
        blocks.delete(id);
        return line.replace(blockid, `<span id="${blockid}" class="blockid"></span> ${blockid}`);
      }
    }
    return line;
  });

  [...blocks.values()].forEach(({ id, position: { start, end } }) => {
    const idx = start.line;
    lines[idx] = `<span id="^${id}" class="blockid"></span>\n\n` + lines[idx];
  });
  return lines.join("\n");
}

async function renderHtml({
  app,
  markdown,
  file,
  comp,
  viewEl,
}: {
  app: App;
  markdown: string;
  file: TFile;
  comp: Component;
  viewEl: HTMLDivElement;
}) {
  const fragment = {
    children: undefined,
    appendChild(e: DocumentFragment) {
      this.children = e?.children;
      throw new Error("exit");
    },
  } as unknown as HTMLElement;

  const promises: Promise<unknown>[] = [];
  try {
    // `render` converts Markdown to HTML, and then it undergoes postProcess handling.
    // Here, postProcess handling is not needed.When passed as a fragment, it converts to HTML correctly,
    // but errors occur during recent postProcess handling, thus achieving the goal of avoiding postProcess handling.
    await MarkdownRenderer.render(app, markdown, fragment, file.path, comp);
  } catch (error) {
    /* empty */
  }

  const el = createFragment();
  Array.from(fragment.children).forEach((item) => {
    el.createDiv({}, (t) => {
      return t.appendChild(item);
    });
  });

  viewEl.appendChild(el);

  // @ts-ignore
  // (app: App: param: T) => T
  // MarkdownPostProcessorContext
  await MarkdownRenderer.postProcess(app, {
    docId: generateDocId(16),
    sourcePath: file.path,
    frontmatter: {},
    promises,
    addChild: function (e: Component) {
      return comp.addChild(e);
    },
    getSectionInfo: function () {
      return null;
    },
    containerEl: viewEl,
    el: viewEl,
    displayMode: true,
  });
  await Promise.all(promises);

  viewEl.findAll("a.internal-link").forEach((el: HTMLAnchorElement) => {
    const [title, anchor] = el.dataset.href?.split("#") ?? [];

    if ((!title || title?.length == 0 || title == file.basename) && anchor?.startsWith("^")) {
      return;
    }

    el.removeAttribute("href");
  });
}

export function fixDoc(doc: Document, title: string, resolve?: LinkpathResolver) {
  const dest = modifyDest(doc);
  fixAnchors(doc, dest, title, resolve);
  encodeEmbeds(doc);
  return doc;
}

export function fixDocV2(doc: Document | HTMLDivElement, title: string, resolve?: LinkpathResolver) {
  const dest = modifyDest(doc);
  fixAnchors(doc, dest, title, resolve);
  fixSvgFragmentUrls(doc);
  return doc;
}

const SVG_URL_ATTRS = [
  "marker-end",
  "marker-start",
  "marker-mid",
  "fill",
  "stroke",
  "clip-path",
  "mask",
  "filter",
];

/** Rewrite url(#id) so Chromium print doesn't resolve markers against <base href>. */
export function fixSvgFragmentUrls(root: Document | ParentNode) {
  const base = (document.baseURI || document.URL || "").split("#")[0];
  const rewrite = (value: string) =>
    value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (_m, _q, id) => `url("${base}#${id}")`);

  root.querySelectorAll("svg").forEach((svg) => {
    svg.querySelectorAll("*").forEach((el) => {
      for (const attr of SVG_URL_ATTRS) {
        const val = el.getAttribute(attr);
        if (val?.includes("#")) {
          el.setAttribute(attr, rewrite(val));
        }
      }
      const style = el.getAttribute("style");
      if (style?.includes("url(") && style.includes("#")) {
        el.setAttribute("style", rewrite(style));
      }
    });
  });
}

export function encodeEmbeds(doc: Document) {
  const spans = Array.from(doc.querySelectorAll("span.markdown-embed")).reverse();
  spans.forEach((span: HTMLElement) => {
    span.textContent = encodeURIComponent(span.innerHTML);
  });
}

export async function fixWaitRender(data: string, viewEl: HTMLElement) {
  if (data.includes("```dataview") || data.includes("```gEvent") || data.includes("![[")) {
    await sleep(2000);
  }
  try {
    await waitForDomChange(viewEl);
  } catch (error) {
    await sleep(1000);
  }
}

// TODO: base64 to canvas
// TODO: light render canvas
export function fixCanvasToImage(el: HTMLElement) {
  for (const canvas of Array.from(el.querySelectorAll("canvas"))) {
    const data = canvas.toDataURL();
    const img = document.createElement("img");
    img.src = data;
    copyAttributes(img, canvas.attributes);
    img.className = "__canvas__";

    canvas.replaceWith(img);
  }
}

export function createWebview(scale = 1.25) {
  const webview = document.createElement("webview");
  webview.src = `app://obsidian.md/help.html`;
  webview.setAttribute(
    "style",
    `height:calc(${scale} * 100%);
     width: calc(${scale} * 100%);
     transform: scale(${1 / scale}, ${1 / scale});
     transform-origin: top left;
     border: 1px solid #f2f2f2;
    `,
  );
  webview.nodeintegration = true;
  return webview;
}

export function makeWebviewJs(doc: Document) {
  return `
      document.body.innerHTML = decodeURIComponent(\`${encodeURIComponent(doc.body.innerHTML)}\`);
      document.head.innerHTML = decodeURIComponent(\`${encodeURIComponent(document.head.innerHTML)}\`);

      // Function to recursively decode and replace innerHTML of span.markdown-embed elements
      function decodeAndReplaceEmbed(element) {
				// Replace the innerHTML with the decoded content
        element.innerHTML = decodeURIComponent(element.innerHTML);
				// Check if the new content contains further span.markdown-embed elements
        const newEmbeds = element.querySelectorAll("span.markdown-embed");
        newEmbeds.forEach(decodeAndReplaceEmbed);
      }

      // Start the process with all span.markdown-embed elements in the document
      document.querySelectorAll("span.markdown-embed").forEach(decodeAndReplaceEmbed);

      document.body.setAttribute("class", \`${document.body.getAttribute("class")}\`)
      document.body.setAttribute("style", \`${document.body.getAttribute("style")}\`)
      document.body.addClass("theme-light");
      document.body.removeClass("theme-dark");
      document.title = \`${doc.title}\`;
      `;
}

function waitForDomChange(target: HTMLElement, timeout = 2000, interval = 200): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout;
    const observer = new MutationObserver((m) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        observer.disconnect();
        resolve(true);
      }, interval);
    });

    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });

    setTimeout(() => {
      observer.disconnect();
      reject(new Error(`timeout ${timeout}ms`));
    }, timeout);
  });
}

function serializeSheet(sheet: CSSStyleSheet): string {
  try {
    return Array.from(sheet.cssRules)
      .map((rule) => rule.cssText)
      .join("\n");
  } catch {
    return "";
  }
}

function isPrintStyleNode(node: Node): node is HTMLStyleElement | HTMLLinkElement {
  if (node instanceof HTMLStyleElement) {
    return !node.textContent?.includes("\u037C1");
  }
  return node instanceof HTMLLinkElement && node.type === "text/css";
}

function clonePrintStyle(node: HTMLStyleElement | HTMLLinkElement) {
  const clone = node.cloneNode(true);
  if (node instanceof HTMLStyleElement && clone instanceof HTMLStyleElement && node.sheet) {
    if (node.id === "MJX-CHTML-styles" || !node.textContent?.trim()) {
      const text = serializeSheet(node.sheet);
      if (text) {
        clone.textContent = text;
      }
    }
  }
  return clone;
}

async function openPrintWindow(): Promise<Window> {
  const ipc = (window as unknown as { require: NodeRequire }).require("electron").ipcRenderer;
  const token = ipc.sendSync("popup-token");
  if (!token) {
    throw new Error("无法打开打印窗口");
  }
  const popup = window.open("about:blank", "_blank", `token=${token},hide=true`);
  if (!popup) {
    throw new Error("无法打开打印窗口");
  }
  const start = Date.now();
  while (!popup.document?.body) {
    if (Date.now() - start > 3000) {
      popup.close();
      throw new Error("无法打开打印窗口");
    }
    await sleep(20);
  }
  return popup;
}

async function popupIpc(popup: Window): Promise<electron.IpcRenderer> {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const req = (popup as unknown as { require?: NodeRequire }).require;
    if (typeof req === "function") {
      (popup as unknown as { electron: typeof electron }).electron = req("electron");
      return req("electron").ipcRenderer;
    }
    await sleep(20);
  }
  throw new Error("无法打开打印窗口");
}

function preparePrintDocument(popup: Window) {
  const doc = popup.document;
  const base = doc.createElement("base");
  base.href = location.href;
  doc.head.appendChild(base);
  doc.documentElement.lang = document.documentElement.lang;
}

/** Run Obsidian's DOM helpers inside the print window, same as its p1() step. */
function enhancePrintWindow(popup: Window) {
  const enhance = (window as unknown as { globalEnhance?: () => void }).globalEnhance;
  if (typeof enhance !== "function") {
    return;
  }
  const compile = (popup as unknown as { Function: FunctionConstructor }).Function;
  const run = compile("return (" + enhance.toString() + ")();");
  run();
}

const POPUP_STYLE_SKIP = new Set(["--zoom-factor", "--keyboard-height"]);
const relayedVars = new WeakMap<HTMLElement, Set<string>>();

/** Match Obsidian's popout style relay: body classes and inline custom properties. */
function copyBodyState(target: HTMLElement) {
  target.className = document.body.className;
  target.classList.remove("theme-dark");
  target.classList.add("theme-light");
  const source = document.body.style;
  const seen = new Set<string>();
  for (let i = 0; i < source.length; i++) {
    const name = source.item(i);
    if (!name.startsWith("--") || POPUP_STYLE_SKIP.has(name)) {
      continue;
    }
    target.style.setProperty(name, source.getPropertyValue(name), source.getPropertyPriority(name));
    seen.add(name);
  }
  const previous = relayedVars.get(target);
  if (previous) {
    for (const name of previous) {
      if (!seen.has(name)) {
        target.style.removeProperty(name);
      }
    }
  }
  relayedVars.set(target, seen);
}

/** Keep cloned styles and font variables in sync until print-to-pdf returns. */
function startPrintStyleRelay(popup: Window) {
  const doc = popup.document;
  const clones = new WeakMap<Node, Node>();
  const base = doc.head.querySelector("base");
  const pinned: Node[] = base ? [base] : [];
  let current: Node[] = [];

  const cloneOf = (node: HTMLStyleElement | HTMLLinkElement, refresh: boolean) => {
    if (refresh) {
      clones.delete(node);
    }
    let clone = clones.get(node);
    if (!clone || clone.ownerDocument !== doc) {
      clone = clonePrintStyle(node);
      clones.set(node, clone);
    }
    return clone;
  };

  const syncStyles = (refreshMathJax: boolean) => {
    const next: Node[] = [...pinned];
    for (const node of Array.from(document.head.childNodes)) {
      if (!isPrintStyleNode(node)) {
        continue;
      }
      const refresh = refreshMathJax && node instanceof HTMLStyleElement && node.id === "MJX-CHTML-styles";
      next.push(cloneOf(node, refresh));
    }
    for (const prev of current) {
      if (!next.includes(prev)) {
        prev.parentNode?.removeChild(prev);
      }
    }
    const head = doc.head;
    let cursor = head.lastChild;
    for (let i = next.length - 1; i >= 0; i--) {
      const node = next[i];
      if (cursor !== node) {
        head.insertBefore(node, cursor ? cursor.nextSibling : null);
      } else {
        cursor = cursor?.previousSibling ?? null;
      }
    }
    current = next;
    const snippet = head.querySelector("#bep-export-snippet");
    if (snippet) {
      head.appendChild(snippet);
    }
  };

  const syncBody = () => {
    if (!doc.body) {
      return;
    }
    copyBodyState(doc.body);
    const fontSize = getComputedStyle(document.body).fontSize;
    if (fontSize) {
      doc.documentElement.style.setProperty("font-size", fontSize);
    }
  };

  const sync = (refreshMathJax = false) => {
    if (popup.closed || !doc.body) {
      return;
    }
    syncStyles(refreshMathJax);
    syncBody();
  };

  const observer = new MutationObserver((mutations) => {
    let styles = false;
    let body = false;
    const mark = (node: Node) => {
      if (node instanceof HTMLStyleElement || node instanceof HTMLLinkElement) {
        clones.delete(node);
        styles = true;
      }
    };
    for (const mutation of mutations) {
      if (mutation.target === document.body) {
        body = true;
        continue;
      }
      mark(mutation.target);
      mutation.addedNodes.forEach(mark);
      mutation.removedNodes.forEach(mark);
    }
    if (popup.closed || !doc.body) {
      return;
    }
    if (styles) {
      syncStyles(false);
    }
    if (body) {
      syncBody();
    }
  });
  observer.observe(document.head, {
    attributes: true,
    attributeFilter: ["data-change"],
    subtree: true,
    childList: true,
    characterData: true,
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  sync(true);

  return {
    stop: () => observer.disconnect(),
    sync: () => sync(true),
  };
}

async function appendExportSnippet(target: Document, snippetPath?: string) {
  if (!snippetPath || snippetPath === "0") {
    return;
  }
  try {
    const css = await readFile(snippetPath, "utf8");
    const style = target.createElement("style");
    style.id = "bep-export-snippet";
    style.textContent = css;
    target.head.appendChild(style);
  } catch (error) {
    console.warn("读取导出 CSS 片段失败", error);
  }
}

async function renderOfficialNote({
  app,
  file,
  config,
  comp,
  printEl,
  extra,
}: {
  app: App;
  file: TFile;
  config?: ExportConfigType;
  comp: Component;
  printEl: HTMLElement;
  extra?: { title?: string; id?: string };
}) {
  const frontMatter = getFrontMatter(app, file);
  const doc = printEl.ownerDocument;
  const viewEl = doc.createElement("div");
  viewEl.className = "markdown-preview-view markdown-rendered";
  viewEl.dataset.path = file.path;
  viewEl.classList.toggle("rtl", !!app.vault.getConfig("rightToLeft"));
  viewEl.classList.toggle("show-properties", app.vault.getConfig("propertiesInDocument") !== "hidden");
  for (const name of getCssclasses(frontMatter)) {
    if (name && !String(name).includes(" ")) {
      viewEl.classList.add(String(name));
    }
  }
  if (config?.showTitle !== false) {
    const title = doc.createElement("h1");
    title.className = "__title__";
    title.textContent = extra?.title ?? pdfDocumentTitle(frontMatter, file.basename);
    if (extra?.id) {
      title.id = extra.id;
    }
    viewEl.appendChild(title);
  }
  printEl.appendChild(viewEl);

  const data = await readNote(app, file);
  const holder = {
    children: undefined as HTMLCollection | undefined,
    appendChild(fragment: DocumentFragment) {
      this.children = fragment?.children;
      throw new Error("exit");
    },
  };
  try {
    await MarkdownRenderer.render(app, data ?? "", holder as unknown as HTMLElement, file.path, comp);
  } catch (error) {
    if ((error as Error)?.message !== "exit") {
      throw error;
    }
  }

  for (const node of Array.from(holder.children ?? [])) {
    if (node.tagName === "HR") {
      viewEl.appendChild(node);
    } else {
      const wrap = doc.createElement("div");
      wrap.appendChild(node);
      viewEl.appendChild(wrap);
    }
  }

  const promises: Promise<unknown>[] = [];
  // @ts-ignore MarkdownRenderer.postProcess is not in the public type
  await MarkdownRenderer.postProcess(app, {
    docId: generateDocId(16),
    sourcePath: file.path,
    frontmatter: frontMatter,
    promises,
    addChild: (child: Component) => comp.addChild(child),
    getSectionInfo: () => null,
    replace: () => null,
    containerEl: viewEl,
    el: viewEl,
    displayMode: true,
  });
  await Promise.all(promises);

  viewEl.querySelectorAll("a.internal-link").forEach((link) => {
    link.removeAttribute("href");
  });
  return frontMatter;
}

async function printWithLinkPages({
  enabled,
  root,
  filepath,
  printOnce,
}: {
  enabled?: boolean;
  root: ParentNode;
  filepath: string;
  printOnce: (filepath: string) => Promise<unknown>;
}) {
  await printOnce(filepath);
  if (!enabled) {
    return;
  }
  let snapshot = await readInternalLinkPages(await readFile(filepath));
  applyInternalLinkPages(root, snapshot.pages);
  await printOnce(filepath);
  const next = await readInternalLinkPages(await readFile(filepath));
  if (!sameDestPages(snapshot, next)) {
    applyInternalLinkPages(root, next.pages);
    await printOnce(filepath);
  }
}

export async function printFilesInHiddenWindow({
  app,
  files,
  config,
  options,
  showInternalLinkPages,
}: {
  app: App;
  files: TFile[];
  config?: ExportConfigType;
  options: electron.PrintToPDFOptions & { filepath: string };
  showInternalLinkPages?: boolean;
}): Promise<{ headings: TreeNode; frontMatter: FrontMatterCache }> {
  if (!files.length) {
    throw new Error("没有可导出的笔记");
  }
  const popup = await openPrintWindow();
  const comp = new Component();
  comp.load();
  let stopWatch = () => {};
  try {
    preparePrintDocument(popup);
    enhancePrintWindow(popup);
    const ipc = await popupIpc(popup);
    const relay = startPrintStyleRelay(popup);
    stopWatch = relay.stop;
    await appendExportSnippet(popup.document, config?.cssSnippet);
    await sleep(200);
    copyBodyState(popup.document.body);

    const printEl = popup.document.createElement("div");
    printEl.className = "print";
    popup.document.body.appendChild(printEl);

    for (const file of files) {
      await renderOfficialNote({ app, file, config, comp, printEl });
    }
    const frontMatter = getFrontMatter(app, files[0]);
    popup.document.title = pdfDocumentTitle(frontMatter, files[0].basename);
    fixDocV2(printEl, files[0].basename, noteLinkResolver(app));
    relay.sync();
    await sleep(200);

    await printWithLinkPages({
      enabled: showInternalLinkPages,
      root: printEl,
      filepath: options.filepath,
      printOnce: (filepath) =>
        new Promise((resolve) => {
          ipc.once("print-to-pdf", () => resolve(null));
          ipc.send("print-to-pdf", { ...options, filepath });
        }),
    });
    return { headings: getHeadingTree(printEl), frontMatter };
  } finally {
    stopWatch();
    comp.unload();
    popup.close();
  }
}

/**
 *
 * @param printEl
 * @param options
 */
export async function printToPdf(
  printEl: any,
  options: electron.PrintToPDFOptions & {
    filepath: string;
  },
  extras?: { showInternalLinkPages?: boolean },
) {
  if (printEl instanceof HTMLElement) {
    fixSvgFragmentUrls(printEl);
  }
  const ipc = printEl.win.electron.ipcRenderer as electron.IpcRenderer;
  const printOnce = (filepath: string) =>
    new Promise((resolve) => {
      // 1.ipc先设置监听（确保不会错过主进程的回信）
      ipc.once("print-to-pdf", (event, result) => {
        resolve(result); // 收到回复时，结束等待
      });

      // 2. 发送请求
      ipc.send("print-to-pdf", { ...options, filepath });
    });

  if (printEl instanceof HTMLElement || printEl?.querySelectorAll) {
    await printWithLinkPages({
      enabled: extras?.showInternalLinkPages,
      root: printEl,
      filepath: options.filepath,
      printOnce,
    });
    return;
  }
  return printOnce(options.filepath);
}

export function getCssclasses(frontMatter: FrontMatterCache) {
  const cssclasses = [];
  for (const [key, val] of Object.entries(frontMatter)) {
    if (key.toLowerCase() == "cssclass" || key.toLowerCase() == "cssclasses") {
      if (Array.isArray(val)) {
        cssclasses.push(...val);
      } else {
        cssclasses.push(val);
      }
    }
  }
  return cssclasses;
}
