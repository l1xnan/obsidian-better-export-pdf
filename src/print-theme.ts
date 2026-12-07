/**
 * 获取在暗色主题中定义，但在亮色主题中缺失重构的衍生变量公式
 * @returns {Object} 缺失的衍生变量键值对，例如: { "--table-header-color": "var(--text-normal)" }
 */
export function getDerivedLightVars() {
  const lightVars = new Set();
  const derivedDarkVars: Record<string, string> = {};

  try {
    for (const sheet of document.styleSheets) {
      try {
        const rules = sheet.cssRules || sheet.rules;
        if (!rules) continue;

        for (const rule of rules) {
          if (rule.type !== CSSRule.STYLE_RULE) continue;

          const selector = rule.selectorText;

          // 1. 收集 .theme-light 中主动声明的变量
          if (selector.includes(".theme-light")) {
            const style = rule.style;
            for (let i = 0; i < style.length; i++) {
              const prop = style[i];
              if (prop.startsWith("--")) {
                lightVars.add(prop);
              }
            }
          }

          // 2. 收集 body 或 .theme-dark 中声明的衍生变量（含有 var( 的变量）
          if (selector.includes("body") || selector.includes(".theme-dark")) {
            const style = rule.style;
            for (let i = 0; i < style.length; i++) {
              const prop = style[i];
              if (prop.startsWith("--")) {
                const rawVal = style.getPropertyValue(prop).trim();
                // 筛选包含 var( 的衍生变量
                if (rawVal.includes("var(")) {
                  derivedDarkVars[prop] = rawVal;
                }
              }
            }
          }
        }
      } catch (e) {
        // 忽略跨域样式表 (CORS 限制) 导致的报错
      }
    }
  } catch (e) {
    console.error("读取全局样式表时出错:", e);
  }

  // 3. 过滤并求差集：只保留亮色主题中没有定义的衍生变量
  const missingVars: Record<string, string> = {};
  for (const [prop, rawVal] of Object.entries(derivedDarkVars)) {
    if (!lightVars.has(prop)) {
      missingVars[prop] = rawVal;
    }
  }

  return missingVars;
}

/**
 * 把暗色主题里才会声明的衍生变量写到打印根节点上，让它们在 `.theme-light` 作用域里重新计算。
 * 自定义属性在继承前会先在声明它的元素上计算，所以必须写在 `.print.theme-light` 自身，
 * 不能依赖从 `body.theme-dark` 继承下来的已经算好的值。
 */
export function applyLightVars(el: HTMLElement) {
  const vars = getDerivedLightVars();
  if (Object.keys(vars).length === 0) {
    return;
  }
  el.setCssProps(vars);
}

/** Same light-theme root used for a single note and for a merged v2 PDF. */
export function prepareLightPrintRoot(printEl: HTMLElement) {
  printEl.classList.add("print", "theme-light");
  applyLightVars(printEl);
  return printEl;
}

/** Move each note preview into one light-theme print root. The old roots are removed. */
export function mergePrintRoots(roots: HTMLElement[]) {
  const printEl = document.createElement("div");
  document.body.append(printEl);
  prepareLightPrintRoot(printEl);
  for (const root of roots) {
    const viewEl = root.querySelector(".markdown-preview-view");
    if (viewEl) {
      printEl.append(viewEl);
    }
    root.remove();
  }
  return printEl;
}
