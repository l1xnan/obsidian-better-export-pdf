import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Window } from "happy-dom";
import { mergePrintRoots } from "../src/print-theme.ts";

/**
 * v2 merges several notes into a new print root. That root has to carry
 * theme-light and the dark-theme derived variables, or dark mode prints
 * light text on a white page.
 */

let dom: Window;

beforeEach(() => {
  dom = new Window();
  globalThis.document = dom.document as unknown as Document;
  globalThis.CSSRule = dom.CSSRule as unknown as typeof CSSRule;
  globalThis.Node = dom.Node as unknown as typeof Node;
  const proto = dom.HTMLElement.prototype as HTMLElement & {
    setCssProps?: (props: Record<string, string>) => void;
  };
  proto.setCssProps = function (props) {
    for (const [key, value] of Object.entries(props)) {
      this.style.setProperty(key, value);
    }
  };

  document.body.className = "theme-dark";
  const style = document.createElement("style");
  style.textContent = `
    .theme-light { --text-normal: #222222; }
    body.theme-dark { --table-header-color: var(--text-normal); }
  `;
  document.head.append(style);
});

afterEach(async () => {
  await dom.happyDOM.close();
});

function note(text: string) {
  const root = document.createElement("div");
  root.className = "print theme-light";
  const view = document.createElement("div");
  view.className = "markdown-preview-view";
  view.textContent = text;
  root.append(view);
  document.body.append(root);
  return root;
}

test("a merged v2 print root keeps light theme variables from the dark body", () => {
  const first = note("甲的简介");
  const second = note("乙的简介");

  const merged = mergePrintRoots([first, second]);

  assert.equal(merged.classList.contains("print"), true);
  assert.equal(merged.classList.contains("theme-light"), true);
  assert.equal(merged.style.getPropertyValue("--table-header-color").trim(), "var(--text-normal)");
  assert.deepEqual(
    Array.from(merged.querySelectorAll(".markdown-preview-view"), (view) => view.textContent),
    ["甲的简介", "乙的简介"],
  );
  assert.equal(first.isConnected, false);
  assert.equal(second.isConnected, false);
  assert.equal(merged.parentElement, document.body);
});
