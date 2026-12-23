import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

test("guided billing keeps the chosen shop in both examples and reuses approved automatic taxes", async () => {
  const shop = { id: "phoenix", companyId: "co", name: "Phoenix", address: "123 Sample Road, Phoenix, AZ 85043",
    saved: { mode: "automatic", scope: "location", profileVersionId: "tax1", name: "Phoenix tax", currency: "USD" },
    taxSetup: { mode: "automatic", version: 4, reason: "commercial_profile_required", status: "needs_attention" } };
  const { outputFiles } = buildSync({ stdin: { contents: `
    import { createRoot } from "react-dom/client";
    import { BusinessSetupBilling } from "../onboarding/BusinessSetupBilling.jsx";
    const shop = ${JSON.stringify(shop)};
    if (new URLSearchParams(location.search).has("blank")) Object.assign(shop,{address:"", saved:null, taxSetup:{status:"needs_attention"}});
    createRoot(document.getElementById("root")).render(<BusinessSetupBilling embedded companyId="co" location={shop}
      locations={[shop]} preferences={{authorizationText:"QA permission",invoiceTerms:"Net 30",laborRate:"123"}} />);
    `, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" }, bundle: true, write: false, outfile: "/virtual/setup.js", platform: "browser", format: "esm", jsx: "automatic" });
  const browser = await chromium.launch();
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({ viewport: { width, height: 840 } });
      page.setDefaultTimeout(3500);
      let published;
      await page.route("**/*", route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/admin/business-setup") return route.fulfill({json:{setup:{shopIdentity:{legalName:"Test",address:"Chino CA"}}}});
        if (path === "/api/customer-documents/profile") {
          if (page.url().includes("inherited")) return route.fulfill({json:{profile:{profileId:"default",locationId:null,shopIdentity:{legalName:"Business",address:"Company office"},authorizationText:"Inherited terms"}}});
          if (page.url().includes("existing")) return route.fulfill({json:{profile:{profileId:"own",locationId:"phoenix",version:1,shopIdentity:{legalName:"Business",address:"Document address"},authorizationText:"Saved terms"}}});
          return route.fulfill({status:404,json:{}});
        }
        if (path === "/api/admin/customer-document-profiles") {
          published = route.request().postDataJSON();
          return route.fulfill({json:{profileVersion:{...published,version:1}}});
        }
        const file = outputFiles.find(asset => asset.path.endsWith(path));
        if (file) return route.fulfill({body:file.text,contentType:path.endsWith(".css")?"text/css":"text/javascript"});
        if (path.startsWith("/api/")) return route.fulfill({json:{profiles:[]}});
        return route.fulfill({contentType:"text/html",body:'<html><head><link href="/setup.css" rel="stylesheet"></head><body><div id="root"></div><script type="module" src="/setup.js"></script></body></html>'});
      });
      await page.goto("http://localhost/?commercialCompany=co&commercialLocation=phoenix");
      await page.getByLabel("Legal name",{exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector("textarea")?.value);
      assert.equal(await page.locator("textarea").first().inputValue(),shop.address);
      const button = name => page.getByRole("button",{name,exact:true});
      if (width===390) await button("Preview").click();
      const preview = page.getByRole("region",{name:"Preview document"});
      assert.match(await preview.innerText(),/Phoenix, AZ/);
      assert.match(await preview.innerText(),/\$123\.00/);
      await button("Invoice").click();
      assert.match(await preview.innerText(),/Net 30/);
      if (width===390) await button("Form").click();
      await button("Publish profile").click();
      await page.getByText(/Commercial profile published/).waitFor();
      assert.equal(published.locationId,"phoenix");
      assert.equal(published.automaticSetupVersion,4);
      assert.equal(published.taxProfileVersionId,"tax1");
      assert.equal(published.lineTaxPolicy,null);
      for (const [mode, expected] of [["existing","Document address"],["inherited",shop.address],["blank",""]]) {
        await page.goto("http://localhost/?commercialCompany=co&commercialLocation=phoenix&"+mode);
        await page.locator('#commercial-profile-form[aria-busy="false"]').waitFor();
        assert.equal(await page.locator("textarea").first().inputValue(), expected);
        if (mode === "blank") assert(await button("Publish profile").isDisabled());
        if (mode === "existing") {
          await button("Use shop address").click();
          assert.equal(await page.locator("textarea").first().inputValue(),shop.address);
          assert.equal(await page.getByRole("textbox",{name:"Authorization"}).inputValue(),"Saved terms");
        }
      }
      await page.close();
    }
  } finally { await browser.close(); }
});
