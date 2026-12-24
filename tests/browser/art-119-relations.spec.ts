import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";
import {z} from "zod";

import {publishNew} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

test.describe("Review relations", () => {
  test("ART-119-B ART-119-F: Details relates an artifact found by name or link, both show it, and it opens in place across projects", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const created = await fetch(`${fixture.server.baseUrl}/api/v1/projects`, {
        body: JSON.stringify({name: "Team"}),
        headers: {
          Authorization: `Bearer ${fixture.installation.apiToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "relations-create-team-project",
        },
        method: "POST",
      });
      const team = z.object({project: z.object({id: z.string()})}).parse(await created.json()).project.id;
      const publish = async (name: string, projectId: string) => (await publishNew(
        fixture.server,
        fixture.installation,
        {
          accessSetting: "account_required",
          content: `<!doctype html><h1>${name}</h1>`,
          idempotencyKey: `relations-sample-${name.replaceAll(" ", "-")}`,
          name,
          projectId,
        },
      )).body;
      const elsewhere = await publish("Team analysis", team);
      await publish("First analysis", "prj_default");
      await publish("Second analysis", "prj_default");
      await localLogin(fixture);
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading");
      await expect(preview).toHaveText("Second analysis");
      await page.getByRole("tab", {name: /Details/u}).click();
      const details = page.getByRole("tabpanel");
      const related = details.locator(".as-relations").getByRole("listitem");
      await expect(details.getByText("No related artifacts")).toBeVisible();

      // Found by name in the open project; the open artifact is not offered.
      await details.getByRole("button", {name: "Relate"}).click();
      const dialog = page.getByRole("dialog", {name: "Relate Second analysis"});
      await dialog.getByRole("textbox", {name: "Other artifact"}).fill("analysis");
      await expect(dialog.getByRole("radio")).toHaveCount(1);
      await dialog.getByRole("radio", {name: "First analysis"}).check();
      const accessibility = await new AxeBuilder({page})
        .include(".as-confirm-dialog")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);
      await dialog.getByRole("button", {name: "Relate"}).click();
      await expect(related).toHaveText([/Continues\s*First analysis/u]);

      // A link finds an artifact in another project.
      await details.getByRole("button", {name: "Relate"}).click();
      await dialog.getByRole("combobox", {name: "This artifact"}).selectOption("related");
      await dialog.getByRole("textbox", {name: "Other artifact"}).fill(elsewhere.links.review);
      await dialog.getByRole("radio", {name: "Team analysis"}).check();
      await dialog.getByRole("button", {name: "Relate"}).click();
      await expect(related).toHaveCount(2);

      // It opens in place, in its own project, and shows the way back.
      await related.getByRole("link", {name: "Team analysis"}).click();
      await expect(preview).toHaveText("Team analysis");
      await expect(page).toHaveURL(new RegExp(`project=${team}`, "u"));
      await expect(related).toHaveText([/Related to\s*Second analysis/u]);
      await related.getByRole("button", {name: "Remove relation to Second analysis"}).click();
      await expect(details.getByText("No related artifacts")).toBeVisible();

      // An unknown link says so and relates nothing.
      await details.getByRole("button", {name: "Relate"}).click();
      const other = page.getByRole("dialog", {name: "Relate Team analysis"});
      await other.getByRole("textbox", {name: "Other artifact"}).fill("art_missing");
      await expect(other.getByRole("alert")).toContainText("does not exist");
      await expect(other.getByRole("button", {name: "Relate"})).toBeDisabled();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
