import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {publishNew, publishVersion} from "../support/publishing.js";
import {RestrictedAccessClient, type Actor, type KeyActor} from "../support/restricted-access.js";
import {
  createTestInstallation,
  fetchVersion,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const archivedSchema = z.object({
  artifact: z.object({archivedAt: z.string().nullable(), id: z.string()}),
});
const listSchema = z.object({
  artifacts: z.array(z.object({artifact: z.object({name: z.string()})})),
});
const catalogSchema = listSchema.extend({
  catalog: z.object({
    propertyCounts: z.object({archived: z.number()}),
    tagChoices: z.array(z.object({count: z.number(), tag: z.string()})),
    total: z.number(),
  }),
});
const actionsSchema = z.object({actions: z.array(z.object({action: z.string()}))});
const mcpListSchema = z.object({
  artifacts: z.array(z.object({archivedAt: z.string().nullable(), name: z.string()})),
});

function names(page: z.infer<typeof listSchema>): string[] {
  return page.artifacts.map(({artifact}) => artifact.name).toSorted();
}

describe("archiving one artifact", () => {
  let ada: KeyActor;
  let client: RestrictedAccessClient;
  let grace: KeyActor;
  let installation: TestInstallation;
  let server: RunningTestServer;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    ada = await client.member("Ada", "ada@example.test");
    grace = await client.member("Grace", "grace@example.test");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  async function publish(
    name: string,
    accessSetting: "account_required" | "public_link" | "restricted" = "account_required",
  ) {
    return (await publishNew(server, {...installation, apiToken: ada.token}, {
      accessSetting,
      content: `<p>${name}</p>`,
      idempotencyKey: `archive-publish-${name.replaceAll(" ", "-")}`,
      name,
      tags: ["payments"],
    })).body;
  }

  function setArchived(actor: Actor, artifactId: string, archived: boolean) {
    return client.api(actor, "PATCH", `/api/v1/artifacts/${artifactId}/archived`, {archived});
  }

  async function catalog(actor: Actor, query = "") {
    return catalogSchema.parse(
      await (await client.api(actor, "GET", `/api/v1/catalog${query}`)).json(),
    );
  }

  test("ART-118-B: an archived artifact leaves the default list and search, and everything else about it stays", async () => {
    expect.hasAssertions();
    const kept = await publish("Kept report");
    const old = await publish("Old report", "public_link");
    const target = `/api/v1/artifacts/${old.artifact.id}`;
    const comment = await client.api(
      ada, "POST", `${target}/versions/${old.version.id}/comments`, {body: "Still true."},
    );
    expect(comment.status).toBe(201);

    const answer = await setArchived(ada, old.artifact.id, true);
    expect(answer.status).toBe(200);
    const {artifact} = archivedSchema.parse(await answer.json());
    expect(artifact.archivedAt).not.toBeNull();

    // Gone from what a reader sees first, and counted so it can be found.
    expect(await client.listedNames(ada)).toEqual(["Kept report"]);
    expect(await client.listedNames(ada, "?archived=include")).toEqual(
      expect.arrayContaining(["Kept report", "Old report"]),
    );
    const found = await catalog(grace, "?q=report");
    expect(names(found)).toEqual(["Kept report"]);
    expect(found.catalog).toMatchObject({propertyCounts: {archived: 1}, total: 1});
    const archivedOnly = await catalog(grace, "?q=report&has=archived");
    expect(names(archivedOnly)).toEqual(["Old report"]);
    expect(archivedOnly.catalog.total).toBe(1);
    const overMcp = async (has: string[]) => mcpListSchema.parse(
      (await client.mcp(ada, "artifact_list", {has})).structured,
    ).artifacts;
    expect((await overMcp([])).map(({name}) => name)).toEqual(["Kept report"]);
    expect(await overMcp(["archived"])).toEqual([
      expect.objectContaining({archivedAt: artifact.archivedAt, name: "Old report"}),
    ]);

    // The link, the bytes, the comments, and new versions are as before.
    const page = await fetchVersion(server, old.links.version);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Old report");
    const comments = await client.api(grace, "GET", `${target}/comments`);
    expect(await comments.text()).toContain("Still true.");
    const next = await publishVersion(server, {...installation, apiToken: ada.token}, {
      artifactId: old.artifact.id,
      content: "<p>Corrected</p>",
      expectedCurrentVersionId: old.version.id,
      idempotencyKey: "archive-second-version",
    });
    expect(next.response.status).toBe(201);
    expect(await client.read(ada, old.artifact.id))
      .toMatchObject({accessSetting: "public_link", archivedAt: artifact.archivedAt});

    // Archiving again changes nothing; bringing it back lists it once more.
    expect(archivedSchema.parse(await (await setArchived(ada, old.artifact.id, true)).json()))
      .toEqual({artifact: expect.objectContaining({archivedAt: artifact.archivedAt})});
    const back = await client.mcp(ada, "artifact_set_archived", {
      archived: false, artifactId: old.artifact.id, idempotencyKey: "archive-bring-back-key",
    });
    expect(archivedSchema.parse(back.structured).artifact.archivedAt).toBeNull();
    expect(names(await catalog(grace))).toEqual(["Kept report", "Old report"]);
    const history = actionsSchema.parse(
      await (await client.api(ada, "GET", `${target}/actions`)).json(),
    ).actions.map(({action}) => action);
    expect(history.filter((action) => action.endsWith("archive"))).toEqual(["unarchive", "archive"]);
    expect(await client.read(ada, kept.artifact.id)).toMatchObject({archivedAt: null});
  });

  test("ART-118-F: archiving opens nothing, and only someone who manages the artifact archives it", async () => {
    expect.hasAssertions();
    const hidden = await publish("Hidden report", "restricted");
    await publish("Other report");
    expect((await setArchived(ada, hidden.artifact.id, true)).status).toBe(200);

    // The owner finds it; to everybody else there is nothing to find or count.
    expect(names(await catalog(ada, "?has=archived"))).toEqual(["Hidden report"]);
    const seen = await catalog(grace, "?has=archived");
    expect(seen).toMatchObject({artifacts: [], catalog: {propertyCounts: {archived: 0}, total: 0}});
    expect(await client.listedNames(grace, "?archived=include")).toEqual(["Other report"]);
    const hiddenPath = `/api/v1/artifacts/${hidden.artifact.id}`;
    expect((await client.api(grace, "GET", hiddenPath)).status).toBe(404);
    const [refused, missing] = await Promise.all(
      [hidden.artifact.id, "art_missing"].map(async (id) => {
        const answer = await setArchived(grace, id, false);
        return {body: await answer.text(), status: answer.status};
      }),
    );
    expect(refused).toEqual(missing);
    expect(refused?.status).toBe(404);

    // Reading a shared artifact is not managing it.
    const granted = await client.api(ada, "PUT", `${hiddenPath}/grants/${grace.memberId ?? ""}`);
    expect(granted.status).toBe(200);
    expect((await setArchived(grace, hidden.artifact.id, false)).status).toBe(403);
    expect((await client.read(ada, hidden.artifact.id)).archivedAt).not.toBeNull();
  });
});
