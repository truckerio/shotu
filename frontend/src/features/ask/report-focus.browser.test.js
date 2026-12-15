import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

test("Ask guides natural questions and limits archive choices to company admins with every shop", async () => {
  const bundle = buildSync({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { AskAssistantProvider } from "../../app/AskAssistant.jsx";
        import { AskWorkspace } from "./AskWorkspace.jsx";
        const root = createRoot(document.getElementById("root"));
        const actor = {role:"admin", companyMemberships:[{companyId:"a",role:"admin"},{companyId:"b",role:"office"},{companyId:"c",role:"mechanic"}]};
        window.show = (id, shops) => root.render(
          <AskAssistantProvider actor={actor}>
            <AskWorkspace key={id+shops} companyId={id} locationIds={shops}
              locations={["1","2"].map(shop=>({id:shop,name:shop,companyId:id}))}/>
          </AskAssistantProvider>);
      `,
      loader: "jsx",
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    outfile: "app.js",
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const sent = [];
    await page.route("**/*", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<div id="root"></div>',
        });
      if (path.endsWith("/messages"))
        sent.push(route.request().postDataJSON().text);
      await route.fulfill({
        json: {
          pins: [],
          conversations: [],
          conversation: { id: "conv" },
          run: { status: "complete" },
        },
      });
    });
    await page.goto("http://localhost/");
    await page.addScriptTag({
      content: bundle.outputFiles.find((file) => file.path.endsWith(".js"))
        .text,
    });
    const show = async (id, shops) => {
      await Promise.all([
        page.waitForResponse((response) =>
          response.url().endsWith("/conversations?companyId=" + id),
        ),
        page.evaluate(([id, shops]) => window.show(id, shops), [id, shops]),
      ]);
    };
    const ask = async (text) => {
      await page.getByRole("textbox").fill(text);
      await page.locator(".ask-composer button").click();
    };
    const focus = page.getByLabel("Report focus");
    for (const [id, shops, allowed] of [
      ["b", ["1", "2"], false],
      ["a", ["1"], false],
      ["a", ["1", "2"], true],
    ]) {
      await show(id, shops);
      await ask("Show me a report");
      await focus.waitFor();
      assert.equal(
        await focus.getByText("Service history", { exact: true }).count(),
        Number(allowed),
        id,
      );
      await ask("Service history report");
      assert.equal(
        await focus.getByText("Service orders", { exact: true }).count(),
        Number(allowed),
        id,
      );
    }
    await ask("What did we purchase last month?");
    const waitForMessage = () =>
      page.waitForResponse((response) => response.url().endsWith("/messages"));
    await Promise.all([
      waitForMessage(),
      focus.getByText("Quantity by part").click(),
    ]);
    await page.waitForFunction(() => !document.querySelector(".ask-focus"));
    await show("c", ["1"]);
    await Promise.all([waitForMessage(), ask("Purchase report")]);
    assert.deepEqual(sent, [
      "What did we purchase last month? — show received purchase quantity by part",
      "Purchase report",
    ]);
  } finally {
    await browser.close();
  }
});
