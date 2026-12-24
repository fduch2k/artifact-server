import {expect, test} from "@playwright/test";

import {
  ApiClient,
  issueApiKey,
  signInAdministrator,
} from "../support/agent-dispatch.js";
import {insertMemberSession} from "../support/member-session.js";
import {publishNew} from "../support/publishing.js";
import {RestrictedAccessClient} from "../support/restricted-access.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

const fixtureHtml = "<!doctype html><html lang=\"en\"><head><title>Removal fixture</title></head>"
  + "<body><main><p>Removal target</p></main></body></html>";

test.describe("Review agent removal", () => {
  test("DSP-117-B: an administrator removes an idle agent from Settings, and an agent holding a send stays with the reason shown", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const administrator = await signInAdministrator(fixture.server, fixture.installation);
      const token = await issueApiKey(
        fixture.server,
        administrator,
        ["agent:connect", "agent:dispatch", "artifact:read"],
        "agent key",
      );
      const client = new ApiClient(fixture.server, token);
      await client.registerAgent({
        connectionKey: "removal-probe",
        displayName: "probe",
        workingDirectory: "/work/probe",
      });
      const busy = await client.registerAgent({
        connectionKey: "removal-busy",
        displayName: "busy",
        workingDirectory: "/work/busy",
      });
      const published = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: fixtureHtml,
        idempotencyKey: "removal-browser-publish",
        mediaType: "text/html; charset=utf-8",
        name: "Removal page",
        path: "index.html",
      })).body;
      const thread = await createThreadOverApi(fixture, {
        artifactId: published.artifact.id,
        body: "Keep the busy agent busy.",
        idempotencyKey: "removal-browser-thread",
        path: "index.html",
        versionId: published.version.id,
      });
      const sent = await client.sendDispatch({
        agentId: busy.id,
        idempotencyKey: "removal-browser-send",
        projectId: published.artifact.projectId,
        threadIds: [thread.id],
      });
      expect(sent.status).toBe(201);

      await localLogin(fixture);
      const page = fixture.page;
      await page.goto(`${fixture.server.baseUrl}/review/settings/agents`);
      const list = page.getByRole("list", {name: "Registered agents"});
      await expect(list.getByRole("listitem")).toHaveCount(2, {timeout: 20_000});

      await page.getByRole("button", {name: "Remove probe"}).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("probe leaves every send picker now.")).toBeVisible();
      await dialog.getByRole("button", {name: "Remove agent"}).click();
      await expect(dialog).toHaveCount(0);
      await expect(list.getByRole("listitem")).toHaveCount(1);
      await expect(list.getByRole("listitem", {name: "busy"})).toBeVisible();

      await page.getByRole("button", {name: "Remove busy"}).click();
      await dialog.getByRole("button", {name: "Remove agent"}).click();
      await expect(dialog.getByRole("alert"))
        .toContainText("busy still holds a queued, claimed, or delivered dispatch");
      await page.keyboard.press("Escape");
      await expect(list.getByRole("listitem", {name: "busy"})).toBeVisible();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("DSP-119-B DSP-119-F: a reader removes an idle agent from the send menu, a busy one stays with the reason, and nobody is offered another member's agent", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {installation, page, server} = fixture;
    try {
      const people = await RestrictedAccessClient.start(server, installation);
      const administrator = await signInAdministrator(server, installation);
      const client = new ApiClient(server, await issueApiKey(
        server, administrator, ["agent:connect", "agent:dispatch", "artifact:read"], "agent key",
      ));
      const connect = (name: string) => client.registerAgent({
        capabilities: {beacon: false, evidence: "mailbox"},
        connectionKey: `menu-${name}`,
        displayName: name,
        workingDirectory: `/work/${name}`,
      });
      await connect("probe");
      const busy = await connect("busy");
      await connect("keeper");
      const published = (await publishNew(server, installation, {
        accessSetting: "account_required",
        content: fixtureHtml,
        idempotencyKey: "removal-menu-publish",
        mediaType: "text/html; charset=utf-8",
        name: "Removal menu page",
        path: "index.html",
      })).body;
      const threads = await Promise.all(["sent", "open"].map((word) => createThreadOverApi(fixture, {
        artifactId: published.artifact.id,
        body: `A ${word} comment.`,
        idempotencyKey: `removal-menu-${word}`,
        path: "index.html",
        versionId: published.version.id,
      })));
      expect((await client.sendDispatch({
        agentId: busy.id,
        idempotencyKey: "removal-menu-send",
        projectId: published.artifact.projectId,
        threadIds: [threads[0]?.id ?? ""],
      })).status).toBe(201);

      await localLogin(fixture);
      const review = new URL(published.links.review);
      review.searchParams.delete("view");
      await page.goto(review.href);
      await page.getByRole("tab", {name: "Comments"}).click();
      const menu = page.getByRole("dialog", {name: "Send options"});
      const openMenu = async (): Promise<void> => {
        await page.locator(".as-comments__send-all")
          .getByRole("button", {name: "Choose agent or send with a note"}).click();
        await expect(menu).toBeVisible();
      };
      const confirmation = page.getByRole("dialog", {name: "Remove agent"});

      await openMenu();
      await expect(menu.getByRole("button", {name: /^Remove /u})).toHaveCount(3);
      await menu.getByRole("button", {name: "Remove probe"}).click();
      await expect(confirmation).toContainText("probe leaves every send picker now.");
      await confirmation.getByRole("button", {name: "Remove agent"}).click();
      await expect(confirmation).toHaveCount(0);
      await openMenu();
      await expect(menu.getByRole("button", {name: /^Remove /u})).toHaveCount(2);
      await expect(menu).not.toContainText("probe");

      await menu.getByRole("button", {name: "Remove busy"}).click();
      await confirmation.getByRole("button", {name: "Remove agent"}).click();
      await expect(confirmation.getByRole("alert"))
        .toContainText("busy still holds a queued, claimed, or delivered dispatch");
      await page.keyboard.press("Escape");
      await expect(confirmation).toHaveCount(0);

      // A member sees the same agents but cannot remove what is not theirs.
      const ada = await people.member("Ada Lovelace", "ada@example.test");
      await fixture.context.clearCookies();
      if (ada.memberId === null) throw new Error("Ada was not admitted.");
      const cookies = insertMemberSession(installation, ada.memberId);
      await fixture.context.addCookies([
        {httpOnly: true, name: "artifact_session", sameSite: "Lax", url: server.baseUrl, value: cookies.session},
        {httpOnly: false, name: "artifact_csrf", sameSite: "Lax", url: server.baseUrl, value: cookies.csrf},
      ]);
      await page.goto(review.href);
      await page.getByRole("tab", {name: "Comments"}).click();
      await openMenu();
      await expect(menu).toContainText("keeper");
      await expect(page.getByRole("button", {name: /^Remove /u})).toHaveCount(0);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
