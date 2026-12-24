import {expect, test, type FrameLocator, type Page} from "@playwright/test";

import type {TestSiteFile} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";
import {publishFiles} from "./review-files-fixture.js";

/*
 * CMT-129: links between pages and to other sites work from an HTML artifact in
 * Review, while the sandbox stays scripts-only. The viewer reports a link only
 * for a person's click, on a channel page scripts cannot reach.
 */

const outside = "https://outside.example/guide?from=review#part";

function html(path: string, body: string): TestSiteFile {
  return {
    bytes: new TextEncoder().encode(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Links</title></head><body>${body}</body></html>`,
    ),
    mediaType: "text/html",
    path,
  };
}

function previewOf(page: Page): FrameLocator {
  return page.frameLocator(".as-artifact-frame").frameLocator("iframe");
}

test.describe("Links inside an HTML artifact", () => {
  test("CMT-129-B: a link opens another site or artifact in a new tab, and another page of the version in place", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {context, page} = fixture;
    try {
      const other = await publishFiles(fixture, [html("index.html", "<h1>Other artifact</h1>")], {name: "Other"});
      const published = await publishFiles(fixture, [
        html("index.html", `
          <h1>Start</h1>
          <p><a href="${outside}"><span>Outside guide</span></a></p>
          <p><a href="${outside}" target="_blank">Outside in a tab</a></p>
          <p><a href="${other.links.review}">Other artifact</a></p>
          <p><a href="pages/second.html">Second page</a></p>
          <p><a href="/settings" id="route">Settings route</a></p>
          <p><a href="${outside}" id="menu">Menu</a></p>
          <p><a href="${outside}" id="stopped">Stopped but followed</a></p>
          <output id="route-log"></output>
          <script>
            document.addEventListener("click", (event) => {
              const id = event.target.id;
              if (id === "route") { event.preventDefault(); document.getElementById("route-log").textContent = "routed"; }
              if (id === "menu") { event.preventDefault(); event.target.textContent = "Menu opened"; }
            });
            document.getElementById("stopped").addEventListener("click", (event) => event.stopPropagation());
          </script>`),
        html("pages/second.html", `<h1>Second</h1><p><a href="../index.html">Back to start</a></p>`),
      ]);
      await context.route("https://outside.example/**", (route) => route.fulfill({body: "<h1>Outside</h1>", contentType: "text/html"}));
      await localLogin(fixture);
      const address = new URL(published.links.review);
      address.searchParams.delete("view");
      await page.goto(address.href);
      const preview = previewOf(page);
      await expect(preview.getByRole("heading", {name: "Start"})).toBeVisible();

      const follow = async (name: string): Promise<Page> => {
        const opening = context.waitForEvent("page");
        await preview.getByRole("link", {exact: true, name}).click();
        return opening;
      };
      const visit = async (name: string, target: string): Promise<void> => {
        const opened = await follow(name);
        await expect(opened).toHaveURL(target);
        expect(await opened.evaluate(() => window.opener)).toBeNull();
        expect(await opened.evaluate(() => document.referrer)).toBe("");
        await opened.close();
      };
      // Annotate is the default mode; a plain click follows there too.
      await visit("Outside guide", outside);
      await visit("Outside in a tab", outside);
      await visit("Stopped but followed", outside);
      const artifact = await follow("Other artifact");
      await expect(previewOf(artifact).getByRole("heading", {name: "Other artifact"})).toBeVisible();
      await artifact.close();

      await page.getByRole("button", {exact: true, name: "Interact mode"}).click();
      await visit("Outside guide", outside);

      // The page's own handler keeps the links it takes over.
      const tabs = context.pages().length;
      await preview.locator("#route").click();
      await expect(preview.locator("#route-log")).toHaveText("routed");
      await preview.locator("#menu").click();
      await expect(preview.locator("#menu")).toHaveText("Menu opened");

      await preview.getByRole("link", {name: "Second page"}).click();
      await expect(preview.getByRole("heading", {name: "Second"})).toBeVisible();
      expect(new URL(page.url()).searchParams.get("path")).toBe("pages/second.html");
      await preview.getByRole("link", {name: "Back to start"}).click();
      await expect(preview.getByRole("heading", {name: "Start"})).toBeVisible();
      await page.goBack();
      await expect(preview.getByRole("heading", {name: "Second"})).toBeVisible();
      expect(context.pages()).toHaveLength(tabs);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("CMT-129-F: page scripts open nothing without a click, unsafe and missing targets stay put, and a modified click in Annotate still pins", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {context, page} = fixture;
    try {
      const published = await publishFiles(fixture, [html("index.html", `
        <h1>Hostile</h1>
        <p><a id="auto" href="${outside}">Automatic</a></p>
        <p><a href="missing.html">Missing page</a></p>
        <p><a href="file:///etc/hosts">File link</a></p>
        <p><a href="data:text/html,hello">Data link</a></p>
        <output id="log">waiting</output>
        <script>
          setTimeout(() => {
            const link = document.getElementById("auto");
            link.click();
            link.dispatchEvent(new MouseEvent("click", {bubbles: true, cancelable: true}));
            const direct = window.__plannotatorLinkGuard?.follow("link", {href: link.getAttribute("href")});
            for (const type of ["as-review-open-link", "plannotator-bridge-link-click"]) {
              for (const target of [parent, top]) target.postMessage({href: link.href, type, v: 1}, "*");
            }
            let popup = null;
            try { popup = window.open(link.href, "_blank"); } catch {}
            document.getElementById("log").textContent = "tried " + (popup === null) + " " + (direct !== true);
          }, 0);
        </script>`)]);
      await context.route("https://outside.example/**", (route) => route.fulfill({body: "Outside", contentType: "text/html"}));
      await localLogin(fixture);
      const address = new URL(published.links.review);
      address.searchParams.delete("view");
      await page.goto(address.href);
      const preview = previewOf(page);
      await expect(preview.locator("#log")).toHaveText("tried true true");
      const start = page.url();
      const inert = async (name: string): Promise<void> => {
        await preview.getByRole("link", {name}).click();
        await expect(preview.getByRole("heading", {name: "Hostile"})).toBeVisible();
      };
      await inert("Missing page");
      await inert("File link");
      await inert("Data link");
      await preview.getByRole("link", {name: "Automatic"}).click({modifiers: ["ControlOrMeta"]});
      await expect(page.frameLocator(".as-artifact-frame").getByPlaceholder("Add a comment...")).toBeVisible();
      expect(context.pages()).toHaveLength(1);
      expect(page.url()).toBe(start);
      await expect(page.frameLocator(".as-artifact-frame").locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
