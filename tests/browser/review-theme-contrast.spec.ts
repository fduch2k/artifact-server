import {AxeBuilder} from "@axe-core/playwright";
import {expect, test, type Locator, type Page} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

test.describe("Review theme contrast", () => {
  test("CMT-015-B CMT-015-F: filled and destructive buttons keep their own text color in the dark and light themes", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: "<!doctype html><html lang=\"en\"><head><title>Contrast fixture</title></head>"
          + "<body><h1>Contrast fixture</h1></body></html>",
        idempotencyKey: "review-theme-contrast-fixture",
        mediaType: "text/html; charset=utf-8",
        name: "Contrast fixture",
        path: "index.html",
      });
      await localLogin(fixture);
      const page = fixture.page;
      await page.goto(
        `${fixture.server.baseUrl}/review?project=prj_default`
          + `&artifact=${published.body.artifact.id}&version=${published.body.version.id}`,
      );
      await page.getByRole("tab", {name: "Comments"}).click();
      await page.getByRole("button", {name: "Add a comment"}).click();
      // An empty composer disables its button, and contrast checks skip disabled controls.
      await page.getByRole("textbox", {name: "Add a comment"}).fill("Readable in both themes.");
      const post = page.getByRole("button", {exact: true, name: "Post comment"});
      await expect(post).toBeEnabled();

      await expectReadableButtons(page);
      await page.getByRole("button", {name: "Use light theme"}).first().click();
      await expect(page.locator("html")).toHaveAttribute("data-review-theme", "dawn");
      await expect(post).toBeEnabled();
      await expectReadableButtons(page);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  for (const kind of ["HTML", "Markdown"] as const) {
    test(`CMT-130-B CMT-130-F: a comment marker and its label stay readable on ${kind} pages in both themes`, async ({browser}) => {
      const fixture = await startBrowserFixture(browser);
      try {
        const path = kind === "HTML" ? "index.html" : "notes.md";
        const published = (await publishNew(fixture.server, fixture.installation, {
          accessSetting: "account_required",
          content: kind === "HTML"
            ? "<!doctype html><html lang=\"en\"><title>Marker</title><body><p>Marked paragraph</p></body></html>"
            : "Marked paragraph\n",
          idempotencyKey: "review-marker-contrast",
          mediaType: kind === "HTML" ? "text/html; charset=utf-8" : "text/markdown",
          name: "Marker contrast",
          path,
        })).body;
        await createThreadOverApi(fixture, {
          anchor: {
            htmlAnchor: {point: {x: 0.5, y: 0.5}, selector: "p", tagName: "P", text: "Marked paragraph"},
            originalText: "Marked paragraph",
          },
          artifactId: published.artifact.id,
          body: "Read this marker.",
          idempotencyKey: "review-marker-contrast-thread",
          path,
          versionId: published.version.id,
        });
        await localLogin(fixture);
        const page = fixture.page;
        await page.goto(
          `${fixture.server.baseUrl}/review?project=prj_default`
            + `&artifact=${published.artifact.id}&version=${published.version.id}`,
        );
        const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
        const marker = preview.locator("button[data-plannotator-marker]");
        await expect(marker).toHaveCount(1);
        const readable = async (): Promise<void> => {
          await page.mouse.move(1, 1);
          await marker.hover();
          const label = preview.locator("[data-plannotator-pinpoint-label]");
          await expect(label).toHaveText("Comment 1");
          await expect(label).toBeVisible();
          await expect.poll(async () => contrastRatio(...await colors(label, label, "background-color")))
            .toBeGreaterThanOrEqual(4.5);
          await expect.poll(async () => contrastRatio(...await colors(
            marker.locator(".pn-marker-num"), marker.locator("path"), "fill",
          ))).toBeGreaterThanOrEqual(4.5);
        };
        await readable();
        await page.getByRole("button", {name: "Use light theme"}).first().click();
        await expect(page.locator("html")).toHaveAttribute("data-review-theme", "dawn");
        await readable();
      } finally {
        await stopBrowserFixture(fixture);
      }
    });
  }
});

type Pixel = readonly [red: number, green: number, blue: number];

/** The text color over a surface, both as painted over a white page. */
async function colors(text: Locator, surface: Locator, property: string): Promise<[Pixel, Pixel]> {
  const background = await painted(surface, property, [255, 255, 255]);
  return [await painted(text, "color", background), background];
}

async function painted(node: Locator, property: string, over: Pixel): Promise<Pixel> {
  return node.evaluate((element, {base, name}): Pixel => {
    const canvas = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
    if (canvas === null) throw new Error("No 2D canvas.");
    for (const color of [`rgb(${base.join(" ")})`, getComputedStyle(element).getPropertyValue(name)]) {
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
    }
    const [red = 0, green = 0, blue = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return [red, green, blue];
  }, {base: over, name: property});
}

function luminance(pixel: Pixel): number {
  const [red = 0, green = 0, blue = 0] = pixel.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG 2 contrast ratio. */
function contrastRatio(first: Pixel, second: Pixel): number {
  const [dark = 0, light = 0] = [luminance(first), luminance(second)].toSorted((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * A filled button paints its own text color; the page text color must not leak
 * into it, or the label disappears in one of the themes.
 */
async function expectReadableButtons(page: Page): Promise<void> {
  const post = page.getByRole("button", {exact: true, name: "Post comment"});
  // Colors come back in different notations (oklch, oklab), so compare painted pixels.
  await expect.poll(() => post.evaluate((node) => {
    const canvas = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
    if (canvas === null) throw new Error("No 2D canvas.");
    const paint = (color: string): string => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)).join(",");
    };
    const probe = document.createElement("span");
    probe.className = "text-primary-foreground";
    document.body.append(probe);
    const foreground = paint(getComputedStyle(probe).color);
    probe.remove();
    const label = paint(getComputedStyle(node).color);
    return label === foreground && label !== paint(getComputedStyle(document.body).color);
  })).toBe(true);

  // A theme change fades button colors; measure the colors a reader ends up with.
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations()
      .filter((animation) => animation instanceof CSSTransition)
      .map(({finished}) => finished));
  });
  const contrast = await new AxeBuilder({page})
    .include("[data-slot='button']")
    .withRules(["color-contrast"])
    .analyze();
  expect(contrast.violations).toEqual([]);
}
