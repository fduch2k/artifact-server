import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";
import {z} from "zod";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
  type BrowserFixture,
} from "./browser-fixture.js";

async function createTeam(fixture: BrowserFixture): Promise<string> {
  const response = await fetch(`${fixture.server.baseUrl}/api/v1/projects`, {
    body: JSON.stringify({name: "Team"}),
    headers: {
      Authorization: `Bearer ${fixture.installation.apiToken}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "organize-create-team-project",
    },
    method: "POST",
  });
  return z.object({project: z.object({id: z.string()})}).parse(await response.json()).project.id;
}

function publish(fixture: BrowserFixture, name: string, accessSetting: "account_required" | "public_link" = "account_required") {
  return publishNew(fixture.server, fixture.installation, {
    accessSetting,
    content: `<!doctype html><h1>${name}</h1>`,
    idempotencyKey: `organize-sample-${name.replaceAll(" ", "-")}`,
    name,
  });
}

test.describe("Review archive and move", () => {
  test("ART-118-B ART-118-F: Details archives an artifact with a warning about its public link, and the archived filter brings it back", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      await publish(fixture, "Old plan", "public_link");
      await publish(fixture, "Current plan");
      await localLogin(fixture);
      const rail = page.getByRole("complementary", {name: "Artifact catalog"});
      const cards = rail.locator("[data-result] strong");
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading");
      await rail.getByRole("button", {name: /^Old plan/u}).click();
      await expect(preview).toHaveText("Old plan");
      await page.getByRole("tab", {name: /Details/u}).click();
      const details = page.getByRole("tabpanel");
      await expect(details.getByText("In the list")).toBeVisible();
      await expect(details.getByRole("button", {name: "Move"})).toHaveCount(0);

      await details.getByRole("button", {name: "Archive"}).click();
      const dialog = page.getByRole("dialog", {name: "Archive Old plan?"});
      await expect(dialog).toContainText("Its public link keeps working");
      const accessibility = await new AxeBuilder({page})
        .include(".as-confirm-dialog")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);
      await dialog.getByRole("button", {name: "Archive"}).click();

      // It leaves the list, and stays open for whoever is reading it.
      await expect(details.getByText(/^Archived /u)).toBeVisible();
      await expect(cards).toHaveText(["Current plan"]);
      await expect(preview).toHaveText("Old plan");
      await rail.getByRole("button", {name: "Show only artifacts from the archive, 1"}).click();
      await expect(cards).toHaveText(["Old plan"]);
      await expect(rail.locator("[data-result]").getByText("archived")).toBeVisible();

      await details.getByRole("button", {name: "Bring back"}).click();
      await page.getByRole("dialog").getByRole("button", {name: "Bring back"}).click();
      await expect(details.getByText("In the list")).toBeVisible();
      await rail.getByRole("button", {exact: true, name: "Clear"}).click();
      await expect(cards).toHaveCount(2);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("PRJ-102-B PRJ-102-F: several artifacts move at once, one that cannot is named, and a link with the old project still opens", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const team = await createTeam(fixture);
      const names = ["First", "Second", "Third"];
      const published = await Promise.all(names.map((name) => publish(fixture, name)));
      const [first, second, third] = published.map(({body}) => body);
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error("The samples were not published.");
      }
      await localLogin(fixture);
      const rail = page.getByRole("complementary", {name: "Artifact catalog"});
      const cards = rail.locator("[data-result] strong");
      await expect(cards).toHaveCount(3);
      // The open artifact is among the moved ones, and the reader still stays with the list.
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading");
      await rail.getByRole("button", {name: /^First/u}).click();
      await expect(preview).toHaveText("First");
      const oldLink = `${fixture.server.baseUrl}/review?project=prj_default&artifact=${first.artifact.id}&version=${first.version.id}`;

      await rail.getByRole("button", {exact: true, name: "Select"}).click();
      const picked = rail.getByRole("group", {name: "Selected artifacts"});
      await expect(picked.getByRole("button", {name: "Move…"})).toBeDisabled();
      await rail.getByRole("checkbox", {name: "Select First"}).check();
      await rail.getByRole("checkbox", {name: "Select Second"}).check();
      await expect(picked.getByRole("status")).toHaveText("2 selected");
      const accessibility = await new AxeBuilder({page})
        .include(".as-catalog")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);
      // The second one is deleted elsewhere before the move is sent.
      await fetch(`${fixture.server.baseUrl}/api/v1/artifacts/${second.artifact.id}`, {
        body: JSON.stringify({expectedCurrentVersionId: second.version.id}),
        headers: {
          Authorization: `Bearer ${fixture.installation.apiToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "organize-delete-second",
        },
        method: "DELETE",
      });
      await picked.getByRole("button", {name: "Move…"}).click();
      const dialog = page.getByRole("dialog", {name: "Move 2 artifacts"});
      await dialog.getByRole("combobox", {name: "New project"}).selectOption({label: "Team"});
      await dialog.getByRole("button", {name: "Move"}).click();
      await expect(dialog.getByRole("alert")).toContainText("Moved 1 of 2.");
      await expect(dialog.getByRole("alert").getByRole("listitem")).toContainText("Second");
      await dialog.getByRole("button", {name: "Close"}).click();
      await expect(cards).toHaveText(["Third"]);
      await expect(preview).toHaveText("Third");
      await expect(picked).toHaveCount(0);

      // The link names the project the artifact has left.
      await page.goto(oldLink);
      await expect(preview).toHaveText("First");
      await expect(page).toHaveURL(new RegExp(`project=${team}`, "u"));
      await expect(cards).toHaveText(["First"]);

      // Moving the open artifact keeps it open and follows it.
      await page.getByRole("tab", {name: /Details/u}).click();
      await page.getByRole("tabpanel").getByRole("button", {name: "Move"}).click();
      const single = page.getByRole("dialog", {name: "Move First"});
      await single.getByRole("combobox", {name: "New project"}).selectOption({label: "Default"});
      await single.getByRole("button", {name: "Move"}).click();
      await expect(page).toHaveURL(/project=prj_default/u);
      await expect(preview).toHaveText("First");
      await expect(cards).toHaveCount(2);

      // A link to nothing still says so.
      await page.goto(`${fixture.server.baseUrl}/review?project=${team}&artifact=art_missing`);
      await expect(page.getByText("The artifact does not exist.").first()).toBeVisible();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
