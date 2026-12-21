<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type BetterExportPdfPlugin from "../main";
  import type { ExportConfigType, ExportConfigModal, DocType, FileListType, DocV2Type } from "../modal";
  import { Notice, TFile } from "obsidian";
  import { fixDocV2, getFrontMatter, noteLinkResolver, pdfDocumentTitle, printFilesInHiddenWindow, printToPdf, renderMarkdownV2 } from "../render";
  import * as electron from "electron";
  import { getHeadingTree, safeParseInt, sleep } from "../utils";
  import pLimit from "p-limit";
  import { icon, mountCanvas, mountNode } from "../actions";
  const fs = require("fs").promises;
  import { loadPdfJs } from "obsidian";
  import * as os from "os";
  import * as path from "path";
  import { safeFileSlug } from "../external-file";
  import { editPDF, getOutputFile, getOutputPath, getSiblingOutputFile, makePrintOptions, writePdfFile } from "../pdf";
  import Switch from "./Switch.svelte";
  import { Mutex } from "../utils/mutex";
  import { initRenderStates, completeRenderState, type RenderState } from "../utils/renderStates";
  import { PageSizeCalculator } from "../utils/pageSize";
 import { px2mm } from "../utils";

  let {
    modal,
    plugin,
    config = $bindable(),
    engine = "2",
  }: {
    modal: ExportConfigModal;
    plugin: BetterExportPdfPlugin;
    config: ExportConfigType;
    engine?: "2" | "3";
  } = $props();

  const settings = $derived(plugin.settings);
  let isPDF = $state(false);
  let rendering = $state(false);

  // State
  let renderStates = $state<RenderState[]>([]);
  let scale = $state(0.75);
  let previewEl = $state<HTMLDivElement>();
  let docs = $state<DocType[]>([]);
  let renderedFiles = $state<TFile[]>([]);
  let previewSizes = $state<{ width: number; height: number }[]>([]);
  let canvasDocs = $state<HTMLCanvasElement[]>([]);
  let pdfCaches = $state<Record<string, string[]>>({});
  let preConfig = $state.snapshot(config);

  const pageSizeCalc = new PageSizeCalculator(config);

  function printOptionsFor(frontMatter?: DocType["frontMatter"]) {
    return makePrintOptions({ ...settings, ...config }, frontMatter);
  }

  export function calcPageSize() {
    if (!previewEl) return;
    scale = pageSizeCalc.calc(previewEl);
  }
  export async function handleChangeSize() {
    await calcPageSize();
  }

  async function renderFiles(data: FileListType, cb?: (i: number) => void) {
    const concurrency = safeParseInt(settings.concurrency) || 5;
    const limit = pLimit(concurrency);
    console.debug("file list data:", data);
    const inputs = data.map((param, i) =>
      limit(async () => {
        const res = await renderMarkdownV2({
          app: modal.app,
          file: param.file,
          config,
        });
        cb?.(i);
        return res;
      }),
    );
    let _docs = [...(await Promise.all(inputs))] as DocV2Type[];

    console.debug(_docs, modal.multiplePdf);

    if (!modal.multiplePdf && _docs.length > 1) {
      _docs = modal.mergeDocV2(_docs);
    }
    return _docs.map(({ doc, ...rest }) => {
      return { ...rest, doc: fixDocV2(doc, doc.title, noteLinkResolver(modal.app)) as HTMLDivElement };
    });
  }

  export async function renderPreview(render = true) {
    if (render) {
      const { data } = await modal.getAllFilesV2();
      renderedFiles = data.map((item) => item.file);
      renderStates = initRenderStates(data);
      docs = await renderFiles(data, (i) => {
        renderStates = completeRenderState(renderStates, i);
      });
    }

    calcPageSize();
  }

  export async function toggleTitle(value: boolean) {
    docs = docs.map(({ doc, ...rest }) => {
      const _title = doc?.querySelector("h1.__title__") as HTMLHeadingElement;
      if (_title) {
        _title.style.display = value ? "block" : "none";
      }
      return { doc, ...rest };
    });

    previewEl?.querySelectorAll("h1.__title__").forEach((el: HTMLHeadElement) => {
      el.style.display = value ? "block" : "none";
    });
  }

  function measurePreviewItem(el: HTMLElement, index: number) {
    const measure = () => {
      previewSizes[index] = { width: el.offsetWidth, height: el.offsetHeight };
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return { destroy: () => observer.disconnect() };
  }

  onMount(() => {
    if (!previewEl) return;
    pageSizeCalc.startObserver(previewEl);

    // Initial render
    renderPreview(true);

    return () => {
      pageSizeCalc.stopObserver();
    };
  });

  onDestroy(() => {
    // 只清理当前组件内部的 .print 元素
    document.querySelectorAll(".print").forEach((el) => el.remove());
  });

  $effect(() => {
    console.debug("config:", $state.snapshot(config));
  });

  const mutex = new Mutex();

  function noticeExportError(error: any) {
    console.error(error);
    const code = error?.code as string | undefined;
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      new Notice("无法覆盖 PDF：文件可能正在被其他程序打开，请关闭后重试。");
    } else {
      new Notice(`导出 PDF 失败：${error?.message ?? error}`);
    }
  }

  async function finishPdf(
    outputFile: string,
    headings: ReturnType<typeof getHeadingTree>,
    frontMatter: DocType["frontMatter"],
    onlyPreview?: boolean,
  ) {
    if (onlyPreview) {
      return;
    }
    let data = await fs.readFile(outputFile);
    data = await editPDF(data, {
      headings,
      frontMatter,
      displayMetadata: settings?.displayMetadata,
      maxLevel: safeParseInt(settings?.maxLevel, 6),
    });
    const writeError = await writePdfFile(outputFile, data);
    if (writeError) {
      return;
    }
    if (config.open) {
      // @ts-ignore
      electron.remote.shell.openPath(outputFile);
    }
  }

  async function exportPreviewNode({
    el,
    outputFile,
    title,
    frontMatter,
    onlyPreview = false,
  }: {
    el: HTMLDivElement;
    outputFile: string;
    title: string;
    frontMatter?: DocType["frontMatter"];
    onlyPreview?: boolean;
  }) {
    const printOptions = printOptionsFor(frontMatter);
    console.debug("printOptions:", printOptions);
    try {
      await mutex.run(async () => {
        document.title = title;
        await printToPdf(el, { ...printOptions, filepath: outputFile });
      });
    } catch (error: any) {
      noticeExportError(error);
      return;
    }
    await finishPdf(outputFile, getHeadingTree(el as unknown as Document), frontMatter, onlyPreview);
  }

  async function exportHiddenWindow({
    files,
    outputFile,
    frontMatter,
    onlyPreview = false,
  }: {
    files: TFile[];
    outputFile: string;
    frontMatter?: DocType["frontMatter"];
    onlyPreview?: boolean;
  }) {
    const resolvedFrontMatter = frontMatter ?? (files[0] ? getFrontMatter(modal.app, files[0]) : undefined);
    const printOptions = printOptionsFor(resolvedFrontMatter);
    console.debug("printOptions:", printOptions);
    let printed: { headings: ReturnType<typeof getHeadingTree>; frontMatter: DocType["frontMatter"] } | undefined;
    try {
      await mutex.run(async () => {
        printed = await printFilesInHiddenWindow({
          app: modal.app,
          files,
          config,
          options: { ...printOptions, filepath: outputFile },
        });
      });
    } catch (error: any) {
      noticeExportError(error);
      return;
    }
    if (!printed) {
      return;
    }
    await finishPdf(outputFile, printed.headings, printed.frontMatter, onlyPreview);
  }

  export async function printDocs({
    docs,
    outfiles,
    cb,
    onlyPreview,
  }: {
    docs: DocType[];
    outfiles: string[];
    cb?: any;
    onlyPreview?: boolean;
  }) {
    if (engine === "3") {
      if (modal.multiplePdf) {
        for (const [i, outfile] of outfiles.entries()) {
          const file = docs[i]?.file;
          if (!file) {
            continue;
          }
          await exportHiddenWindow({
            files: [file],
            outputFile: outfile,
            frontMatter: docs[i]?.frontMatter,
            onlyPreview,
          });
          if (cb) {
            await cb(outfile);
          }
        }
        return;
      }
      const files = renderedFiles.length ? renderedFiles : docs.map((item) => item.file);
      await exportHiddenWindow({
        files,
        outputFile: outfiles[0],
        frontMatter: docs[0]?.frontMatter,
        onlyPreview,
      });
      if (cb && outfiles[0]) {
        await cb(outfiles[0]);
      }
      return;
    }

    const currentTitle = document.title;
    docs.forEach(({ doc }) => {
      (doc as HTMLElement).classList.add("bep-batch-hidden");
    });
    for (const [i, outfile] of outfiles.entries()) {
      const { doc, file, frontMatter } = docs[i] as DocType & { doc: HTMLDivElement };
      const title = pdfDocumentTitle(frontMatter, file.basename);
      doc.classList.remove("bep-batch-hidden");
      await sleep(200);
      await exportPreviewNode({ el: doc, outputFile: outfile, title, frontMatter, onlyPreview });
      doc.classList.add("bep-batch-hidden");
      if (cb) {
        await cb(outfile);
      }
    }
    document.title = currentTitle;
  }

  export async function handlePrintToPDF() {
    const title = (modal.file as TFile)?.basename ?? modal.file?.name;

    const files = [];
    if (modal.multiplePdf) {
      if (settings.saveNextToNote) {
        files.push(...docs.map((item) => getSiblingOutputFile(modal.app, item.file, settings.isTimestamp)));
      } else {
        const outputPath = await getOutputPath(title);
        if (!outputPath) {
          return false;
        }
        files.push(...docs.map((item) => `${outputPath}/${item.file.basename}.pdf`));
      }
    } else {
      const outputFile = settings.saveNextToNote
        ? getSiblingOutputFile(modal.app, modal.file, settings.isTimestamp)
        : await getOutputFile(title, settings.isTimestamp);
      if (!outputFile) {
        return false;
      }
      files.push(outputFile);
    }

    await printDocs({ docs, outfiles: files });
    return true;
  }

  async function renderPdf() {
    // 1. 加载 PDF.js 库
    rendering = true;

    const pdfjsLib = await loadPdfJs();
    const tempDir = os.tmpdir();

    let numPages = 0;

    async function renderCanvas(tmpfile: string) {
      // 2. 读取文件为 ArrayBuffer
      const content = await fs.readFile(tmpfile);

      // // 3. 加载文档
      const loadingTask = pdfjsLib.getDocument({ data: content });
      const pdf = await loadingTask.promise;

      console.debug("loading tmp file", pdf.numPages);

      // 4. 循环处理每一页
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);

        // 创建 Canvas 节点
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");

        const viewport = page.getViewport({ scale: 5 }); // 设置缩放
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        // 渲染到 Canvas
        await page.render({
          canvasContext: context,
          viewport: viewport,
        }).promise;

        // 5. 更新或追加
        if (numPages < canvasDocs.length) {
          canvasDocs[numPages] = canvas; // 覆盖已有位置
        } else {
          canvasDocs.push(canvas); // 追加新元素
        }
        numPages += 1;
      }
    }

    const key = JSON.stringify(config);
    if (!pdfCaches[key]) {
      // 生成一个唯一的文件名

      const tempFiles = docs.map(({ file }, index) =>
        path.join(tempDir, `obsidian-temp-${safeFileSlug(file.path)}-${index}-${Date.now()}.pdf`),
      );
      console.debug("tempFiles", tempFiles);

      await printDocs({ docs, outfiles: tempFiles, cb: renderCanvas, onlyPreview: true });

      pdfCaches[key] = tempFiles;
    } else {
      console.debug(key, pdfCaches[key]);
      for (const file of pdfCaches[key]) {
        await renderCanvas(file);
      }
    }
    canvasDocs.length = numPages;
    rendering = false;

    console.debug("loaded tmp canvas pages:", numPages);
  }

  export function handleOpenDevTools() {
    // @ts-ignore
    const c = document.win.electron.remote.getCurrentWebContents();
    c.openDevTools();
  }

  async function toggleModel(model: string) {
    if (model === "pdf") {
      isPDF = true;
      await renderPdf();
      rendering = false;
    } else {
      isPDF = false;
    }
  }

  $effect(() => {
    const current = $state.snapshot(config);
    const changes = [];

    const keys = [
      "pageSize",
      "scale",
      "landscape",
      "marginBottom",
      "marginLeft",
      "marginRight",
      "marginTop",
      "marginType",
      "displayHeader",
      "displayFooter",
      "showTitle",
    ];

    for (const _key of keys) {
      const key = _key as keyof ExportConfigType;
      if (current?.[key] != preConfig?.[key]) {
        changes.push({ key, oldValue: preConfig[key], newValue: current[key] });
      }
    }

    if (changes.length == 0) {
      return;
    }
    preConfig = current;

    if (!isPDF) return;

    rendering = true;
    const timer = setTimeout(async () => {
      await renderPdf();
      rendering = false;
    }, 300);

    return () => clearTimeout(timer);
  });
</script>

<div class="print-preview">
  <div class="progress">
    {#if renderStates.length > 0 && !renderStates.every((item) => item.status)}
      <div>Rendering...</div>
      {#each renderStates as item}
        <div>
          {#if item.status}
            <span use:icon={"check"}></span>
          {:else}
            <span use:icon={"loader"}></span>
          {/if}
          {item.filename}
        </div>
      {/each}
    {/if}
  </div>
  {#if rendering}
    <div class="rendering">
      <span use:icon={"loader"} style="animation: spin 1s linear infinite;max-width:18px;max-height:18px;"></span>
      <span>Rendering</span>
    </div>
  {/if}
  <Switch initialMode="html" onChange={toggleModel}></Switch>
  <div bind:this={previewEl}>
    <div class="preview-wrapper">
      <div class="print-preview-container" style="--modal-scale: {scale};" style:display={isPDF ? "none" : "block"}>
        {#each docs as item, i}
        <div class="print-size" style:visibility={config.pageSize === "Custom" ? "visible" : "hidden"}>
          {previewSizes[i] ? `${previewSizes[i].width}×${previewSizes[i].height}px\n${px2mm(previewSizes[i].width)}×${px2mm(previewSizes[i].height)}mm` : ""}
        </div>
          {#if modal.multiplePdf}
            <div class="filename">{item.file.name}</div>
          {/if}
          <div class="print-preview-item" use:mountNode={item.doc} use:measurePreviewItem={i}></div>
        {/each}
      </div>
      <div style:display={isPDF ? "block" : "none"}>
        {#each canvasDocs as canvas (canvas)}
          <div class="pdf-canvas-page" use:mountCanvas={canvas}></div>
        {/each}
      </div>
    </div>
  </div>
</div>

<style>
  .rendering {
    position: absolute;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
  }
</style>
