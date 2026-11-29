import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

test("application has no breadcrumb navigation components or styles", async () => {
  async function inspect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
      if (entry.isDirectory()) await inspect(path);
      else if (/\.(jsx|css)$/.test(entry.name)) {
        const source = await readFile(path, "utf8");
        assert.doesNotMatch(source, /ContextBreadcrumbs|context-breadcrumbs|inventory-location-breadcrumb/, path.pathname);
      }
    }
  }
  await inspect(new URL("../../", import.meta.url));
});
