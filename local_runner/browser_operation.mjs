export async function runBrowserOperation(input, task, page, saveScreenshot) {
  async function checkedOrigin() {
    const here = new URL(await page.url());
    if (!input.origins.includes(here.origin)) throw Error("页面来源已变化");
  }
  let result = {};
  if (input.op === "source") {
    await page.goto(input.url);
    const sameOrigin = () => page.url().then(u => input.origins.includes(new URL(u).origin));
    let login = !(await sameOrigin());
    if (!login) {
      if (input.selector) {
        try { await page.waitForSelector(input.selector, {state: "visible", timeout: 10000}); }
        catch { login = true; }
      }
      if (!login) result = await page.evaluate(({selector}) => {
        const node = selector ? document.querySelector(selector) : document.body;
        const text = node?.innerText || "";
        const visiblePassword = [...document.querySelectorAll('input[type="password"]')].some(e => e.getClientRects().length);
        return {login: visiblePassword || (!selector && /请先登录|登录后查看|sign in to continue/i.test(text)),
          text: text.slice(0,40000),
          links: [...(node?.querySelectorAll("a[href]") || [])].filter(e => e.getClientRects().length)
            .slice(0,300).map(e => ({text:e.innerText.slice(0,180),url:e.href})),
          ld: [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0,100).map(e=>e.textContent.slice(0,30000))};
      }, {selector:input.selector});
      login = login || result.login || !(await sameOrigin());
    }
    if (login) { await task.handOff(); result={login:true}; }
    else await task.finish({keep:[]});
  } else if (input.op === "open") {
    if (!input.space || (await page.url()) === "about:blank" || input.navigate)
      await page.goto(input.url);
    await checkedOrigin();
    result = { title: await page.title() };
  } else if (input.op === "finish") {
    await task.finish({ keep: [] });
  } else if (input.op === "handoff") {
    await task.handOff();
  } else {
    await checkedOrigin();
    if (input.op === "history") {
      const tab = await task.newPage();
      try {
        await tab.goto(input.url);
        if (!input.origins.includes(new URL(await tab.url()).origin))
          throw Error("记录页来源已变化");
        await tab.waitForSelector(input.account, {
          state: "visible",
          timeout: 10000,
        });
        result = await tab.evaluate(
          ({ account, receipts }) => {
            const texts = (selector) =>
              [...document.querySelectorAll(selector)]
                .filter(
                  (el) =>
                    el.getClientRects().length &&
                    getComputedStyle(el).visibility !== "hidden",
                )
                .map((el) => el.innerText.trim());
            return {
              url: location.href,
              values: { account: texts(account), records: texts(receipts) },
            };
          },
          { account: input.account, receipts: input.receipts },
        );
        if (!input.origins.includes(new URL(result.url).origin))
          throw Error("记录页来源已变化");
      } finally {
        await tab.close();
      }
    } else if (input.op === "read") {
      result = await page.evaluate(({ root, selectors }) => {
        const visible = (e) =>
          e &&
          e.getClientRects().length &&
          getComputedStyle(e).visibility !== "hidden";
        const parent = root ? document.querySelector(root) : document;
        if (!parent || (root && !visible(parent))) return { missing: true };
        const values = {};
        for (const [key, selector] of Object.entries(selectors ?? {})) {
          const nodes = [...parent.querySelectorAll(selector)].filter(visible);
          values[key] = nodes.map((el) =>
            (el.innerText ?? el.value ?? el.textContent ?? "").trim(),
          );
        }
        const controls = [...parent.querySelectorAll("input,select,textarea")]
          .filter(visible)
          .map((el) => {
            const css = el.id
              ? "#" + CSS.escape(el.id)
              : el.name
                ? el.tagName.toLowerCase() +
                  "[name=" +
                  CSS.escape(el.name) +
                  "]"
                : null;
            const label =
              el.labels?.[0]?.textContent?.trim() ||
              el.getAttribute("aria-label") ||
              el.placeholder ||
              el.name;
            return {
              label,
              selector:
                css && document.querySelectorAll(css).length === 1 ? css : null,
              kind: el.tagName.toLowerCase(),
              type: el.type,
              required: el.required,
              disabled: Boolean(el.disabled || el.readOnly),
              value:
                el.type === "checkbox" || el.type === "radio"
                  ? el.checked
                  : el.value,
              options: el.options
                ? [...el.options].map((o) => ({
                    label: o.label,
                    value: o.value,
                  }))
                : [],
              error: el.validationMessage || "",
            };
          });
        return { values, controls, url: location.href };
      }, input.args);
    } else if (input.op === "write") {
      for (const action of input.actions) {
        await checkedOrigin();
        if (action.kind === "fill")
          await page.fill(action.selector, action.value);
        else if (action.kind === "select")
          await page.selectOption(action.selector, { label: action.value });
        else if (action.kind === "click") await page.click(action.selector);
        else if (action.kind === "file")
          await page.setInputFiles(action.selector, action.files);
        else throw Error("不支持的动作");
      }
    } else if (input.op === "wait") {
      await page.waitForSelector(input.selector, {
        state: "visible",
        timeout: 10000,
      });
    } else if (input.op === "snapshot") {
      result = { snapshot: await page.snapshot({ scope: "full_page" }) };
    } else if (input.op === "shot") {
      const box = await page.evaluate(({ selector, title, phrase }) => {
        const hits = [...document.querySelectorAll(selector)].filter(
          (el) =>
            el.getClientRects().length &&
            el.innerText.includes(title) &&
            el.innerText.includes(phrase),
        );
        if (hits.length !== 1) return null;
        const el = hits[0],
          text = el.innerText
            .replace(title, "")
            .replace(phrase, "")
            .replace(
              /20\d\d[-/]\d{2}[-/]\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?/g,
              "",
            )
            .replace(/[· |，。　\s-]/g, "");
        if (text || el.querySelector("img,canvas,input,video,iframe"))
          return null;
        const r = el.getBoundingClientRect();
        if (
          r.top < 0 ||
          r.left < 0 ||
          r.bottom > innerHeight ||
          r.right > innerWidth ||
          r.width <= 0 ||
          r.height <= 0
        )
          return null;
        return {
          box: [r.left, r.top, r.right, r.bottom],
          viewport: [innerWidth, innerHeight],
        };
      }, input.args);
      if (box) {
        await saveScreenshot();
        result = box;
      }
    } else throw Error("未知操作");
  }
  return result;
}
