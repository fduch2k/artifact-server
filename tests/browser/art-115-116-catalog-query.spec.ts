import {AxeBuilder} from "@axe-core/playwright";
import {expect, test, type Locator} from "@playwright/test";

import {insertMemberSession} from "../support/member-session.js";
import {publishNew} from "../support/publishing.js";
import {RestrictedAccessClient, type KeyActor} from "../support/restricted-access.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
  type BrowserFixture,
} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

interface Sample {
  readonly name: string;
  readonly owner: KeyActor;
  readonly public?: boolean;
  readonly tags: readonly string[];
}

/** Publish in order, so the last sample is the most recently updated. */
async function publishSamples(
  fixture: BrowserFixture,
  samples: readonly Sample[],
): Promise<ReadonlyMap<string, {readonly id: string; readonly versionId: string}>> {
  const published = new Map<string, {readonly id: string; readonly versionId: string}>();
  await samples.reduce(async (previous, sample, index) => {
    await previous;
    const {body} = await publishNew(
      fixture.server,
      {...fixture.installation, apiToken: sample.owner.token},
      {
        accessSetting: sample.public === true ? "public_link" : "account_required",
        content: `<!doctype html><h1>${sample.name}</h1>`,
        idempotencyKey: `catalog-query-sample-${index}`,
        name: sample.name,
        tags: sample.tags,
      },
    );
    published.set(sample.name, {id: body.artifact.id, versionId: body.version.id});
  }, Promise.resolve());
  return published;
}

function cardNames(rail: Locator): Locator {
  return rail.locator("[data-result] strong");
}

test.describe("Review catalog query", () => {
  test("ART-115-B: one field narrows by words and tags, counts what is left, and the address brings the same list back", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const client = await RestrictedAccessClient.start(fixture.server, fixture.installation);
      const ada = await client.member("Ada", "ada@example.test");
      const samples = await publishSamples(fixture, [
        {name: "Harbor map", owner: ada, public: true, tags: ["harbor", "map"]},
        {name: "Tide report", owner: ada, tags: ["harbor", "service-log", "tide"]},
        {name: "Storm report", owner: ada, tags: ["harbor", "service-log"]},
        {name: "Night service", owner: ada, tags: ["service-log"]},
        {name: "Second tide", owner: ada, tags: ["tide", "very-long-tag-one", "very-long-tag-two", "wind"]},
      ]);
      const tide = samples.get("Tide report");
      if (tide === undefined) throw new Error("The sample was not published.");
      await createThreadOverApi(fixture, {
        artifactId: tide.id, body: "Check the scale.", idempotencyKey: "catalog-query-comment",
        path: "index.html", versionId: tide.versionId,
      });
      await localLogin(fixture);
      const rail = page.getByRole("complementary", {name: "Artifact catalog"});
      const field = rail.getByRole("searchbox", {name: "Search artifacts"});
      const total = rail.locator(".as-catalog-summary").getByRole("status");
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading");

      // Most recently updated first; a card shows three tags and counts the rest.
      await expect(total).toHaveText("5 artifacts");
      await expect(cardNames(rail)).toHaveText([
        "Second tide", "Night service", "Storm report", "Tide report", "Harbor map",
      ]);
      const crowded = rail.locator("[data-result]").first();
      await expect(crowded.getByRole("button", {name: /^Narrow by tag/u})).toHaveCount(3);
      await expect(crowded.getByText("+1", {exact: true})).toBeVisible();
      await expect(preview).toHaveText("Second tide");

      // Choices count the whole result; a tag used once has to be typed.
      const narrowing = rail.getByRole("group", {name: "Narrow by"});
      await expect(narrowing.getByRole("button", {name: "Add tag harbor, 3 artifacts"})).toBeVisible();
      await expect(narrowing.getByRole("button", {name: /Add tag wind/u})).toHaveCount(0);
      await expect(rail.getByRole("button", {name: "Show only artifacts with a public link, 1"})).toBeVisible();

      // Words match in any order, and choosing a tag takes only its own word.
      await field.fill("rep SER");
      await expect(cardNames(rail)).toHaveText(["Storm report", "Tide report"]);
      await expect(rail.locator("[data-result] mark").first()).toBeVisible();
      await rail.getByRole("group", {name: "Matching tags"})
        .getByRole("button", {name: "Add tag service-log, 2 artifacts"}).click();
      await expect(field).toHaveValue("rep");
      await expect(field).toBeFocused();
      await expect(cardNames(rail)).toHaveText(["Storm report", "Tide report"]);

      // A tag on a card narrows further, and both tags have to be there.
      await rail.getByRole("button", {name: "Narrow by tag tide"}).click();
      await expect(cardNames(rail)).toHaveText(["Tide report"]);
      await expect(total).toHaveText("1 artifact");
      // Filtering never replaces what is open.
      await expect(preview).toHaveText("Second tide");

      const address = new URL(page.url()).searchParams;
      expect(address.getAll("tag")).toEqual(["service-log", "tide"]);
      expect(address.get("q")).toBe("rep");
      await page.reload();
      await expect(cardNames(rail)).toHaveText(["Tide report"]);
      await expect(field).toHaveValue("rep");
      await expect(preview).toHaveText("Second tide");
      await expect(rail.getByRole("button", {name: "Remove tag service-log"})).toBeVisible();

      const accessibility = await new AxeBuilder({page})
        .include(".as-catalog")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);

      // Backspace in an empty field takes the last tag off again.
      await field.fill("");
      await field.press("Backspace");
      await expect(rail.getByRole("button", {name: "Remove tag tide"})).toHaveCount(0);
      await expect(cardNames(rail)).toHaveText(["Night service", "Storm report", "Tide report"]);
      await rail.getByRole("button", {name: "Show only artifacts with comments, 1"}).click();
      await expect(cardNames(rail)).toHaveText(["Tide report"]);
      await rail.getByRole("button", {exact: true, name: "Clear"}).click();
      await expect(total).toHaveText("5 artifacts");
      await rail.getByRole("combobox", {name: "Sort artifacts"}).selectOption("comments");
      await expect(cardNames(rail).first()).toHaveText("Tide report");
      expect(new URL(page.url()).searchParams.get("sort")).toBe("comments");
      expect(new URL(page.url()).searchParams.has("tag")).toBe(false);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("ART-115-F: a search that finds nothing says what it covers, and an address the catalog cannot mean still opens", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const client = await RestrictedAccessClient.start(fixture.server, fixture.installation);
      const ada = await client.member("Ada", "ada@example.test");
      await publishSamples(fixture, [{name: "Harbor <b>map</b>", owner: ada, tags: ["harbor"]}]);
      await localLogin(fixture);
      const rail = page.getByRole("complementary", {name: "Artifact catalog"});
      const field = rail.getByRole("searchbox", {name: "Search artifacts"});
      // A name is text, highlighted or not.
      await field.fill("map");
      await expect(cardNames(rail)).toHaveText(["Harbor <b>map</b>"]);
      await expect(rail.locator("[data-result] b")).toHaveCount(0);

      await field.fill("arbor");
      await expect(rail.getByText("Nothing matches “arbor”")).toBeVisible();
      await expect(rail.getByText("Search covers names and tags, not page contents.")).toBeVisible();
      await expect(rail.getByRole("group", {name: /tags|Narrow by/u})).toHaveCount(1);
      await rail.getByRole("button", {name: "Clear search"}).last().click();
      await expect(cardNames(rail)).toHaveCount(1);

      const tags = Array.from({length: 30}, (_, index) => `tag=none-${index}`).join("&");
      await page.goto(`${fixture.server.baseUrl}/review?project=prj_default&sort=oldest&has=secret&has=mine&${tags}`);
      await expect(rail.getByText("No artifacts match these filters")).toBeVisible();
      await expect(rail.getByRole("button", {name: "Remove filter mine"})).toBeVisible();
      await expect(rail.getByRole("button", {name: /^Remove tag/u})).toHaveCount(20);
      await expect(rail.getByRole("alert")).toHaveCount(0);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("ART-116-B ART-116-F: every card names its owner, and Mine lists only the viewer's artifacts", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const client = await RestrictedAccessClient.start(fixture.server, fixture.installation);
      const ada = await client.member("Ada", "ada@example.test");
      const grace = await client.member("Grace", "grace@example.test");
      const nightly = await client.issueKey(null, "Nightly job");
      await publishSamples(fixture, [
        {name: "Nightly numbers", owner: nightly, tags: []},
        {name: "Grace's plan", owner: grace, tags: ["plan"]},
        {name: "Ada's plan", owner: ada, tags: ["plan"]},
        {name: "Ada's notes", owner: ada, tags: []},
      ]);
      if (ada.memberId === null) throw new Error("Ada was not admitted.");
      const cookies = insertMemberSession(fixture.installation, ada.memberId);
      await fixture.context.addCookies([
        {httpOnly: true, name: "artifact_session", sameSite: "Lax", url: fixture.server.baseUrl, value: cookies.session},
        {httpOnly: false, name: "artifact_csrf", sameSite: "Lax", url: fixture.server.baseUrl, value: cookies.csrf},
      ]);
      await page.goto(`${fixture.server.baseUrl}/review?project=prj_default`);
      const rail = page.getByRole("complementary", {name: "Artifact catalog"});
      const owners = rail.locator("[data-result] .as-artifact-card__owner");
      await expect(cardNames(rail)).toHaveText(["Ada's notes", "Ada's plan", "Grace's plan", "Nightly numbers"]);
      await expect(owners).toHaveText(["you", "you", "Grace", "Service key · Nightly job"]);
      await expect(rail.getByRole("button", {name: /^Grace's plan · Members · owner Grace/u})).toBeVisible();

      await rail.getByRole("button", {name: "Show only artifacts owned by you, 2"}).click();
      await expect(cardNames(rail)).toHaveText(["Ada's notes", "Ada's plan"]);
      await rail.getByRole("button", {name: "Narrow by tag plan"}).click();
      await expect(cardNames(rail)).toHaveText(["Ada's plan"]);
      await rail.getByRole("button", {name: "Remove filter mine"}).click();
      await expect(cardNames(rail)).toHaveText(["Ada's plan", "Grace's plan"]);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
