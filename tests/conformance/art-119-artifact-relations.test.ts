import {DatabaseSync} from "node:sqlite";
import path from "node:path";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  errorSchema,
  RestrictedAccessClient,
  type Actor,
  type KeyActor,
} from "../support/restricted-access.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const relationsSchema = z.object({
  relations: z.array(z.object({
    artifact: z.object({id: z.string(), name: z.string(), projectId: z.string()}),
    links: z.object({review: z.url()}),
    relation: z.enum(["continues", "continued_by", "related"]),
  })),
});

describe("relations between artifacts", () => {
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
    actor: KeyActor,
    name: string,
    accessSetting: "account_required" | "restricted" = "account_required",
  ): Promise<string> {
    return (await client.publish(actor, installation, name, accessSetting)).artifact.id;
  }

  function relate(actor: Actor, from: string, to: string, relation: string | null) {
    const target = `/api/v1/artifacts/${from}/relations/${to}`;
    return relation === null
      ? client.api(actor, "DELETE", target)
      : client.api(actor, "PUT", target, {relation});
  }

  /** The relations one reader sees, as "relation name". */
  async function seen(actor: Actor, artifactId: string): Promise<string[]> {
    const response = await client.api(actor, "GET", `/api/v1/artifacts/${artifactId}/relations`);
    return relationsSchema.parse(await response.json()).relations
      .map(({artifact, relation}) => `${relation} ${artifact.name}`);
  }

  test("ART-119-B: a relation reads from both sides, across projects and after a move, and either side ends it", async () => {
    const first = await publish(ada, "First analysis");
    const second = await publish(ada, "Second analysis");
    const notes = await publish(grace, "Notes");

    const made = await relate(ada, second, first, "continues");
    expect(made.status).toBe(200);
    const [relation] = relationsSchema.parse(await made.json()).relations;
    expect(relation).toMatchObject({artifact: {id: first, name: "First analysis"}, relation: "continues"});
    expect(new URL(relation?.links.review ?? "").searchParams.get("artifact")).toBe(first);
    expect(await seen(grace, first)).toEqual(["continued_by Second analysis"]);

    // Saying it again adds nothing; saying something else replaces it.
    await relate(ada, second, first, "continues");
    expect(await seen(ada, second)).toEqual(["continues First analysis"]);
    await relate(ada, first, second, "related");
    await relate(ada, second, first, "related");
    expect(await seen(ada, second)).toEqual(["related First analysis"]);
    expect(await seen(ada, first)).toEqual(["related Second analysis"]);

    // Another project makes no difference, and a move keeps the relation.
    const team = z.object({project: z.object({id: z.string()})}).parse(
      await (await client.api(client.administrator, "POST", "/api/v1/projects", {name: "Team"})).json(),
    ).project.id;
    await client.api(ada, "POST", "/api/v1/artifacts/move", {artifactIds: [first], projectId: team});
    expect(await seen(ada, second)).toEqual(["related First analysis"]);

    // MCP says and reads the same.
    const overMcp = relationsSchema.parse((await client.mcp(grace, "artifact_set_relation", {
      artifactId: notes, relatedArtifactId: first, relation: "continues",
    })).structured);
    expect(overMcp.relations[0]).toMatchObject({artifact: {id: first, projectId: team}});
    expect(relationsSchema.parse(
      (await client.mcp(ada, "artifact_relation_list", {artifactId: first})).structured,
    ).relations.map(({artifact}) => artifact.name).toSorted()).toEqual(["Notes", "Second analysis"]);

    // Whoever manages the artifact that was pointed at may end the relation.
    expect((await relate(ada, first, notes, null)).status).toBe(200);
    expect(await seen(grace, notes)).toEqual([]);
    expect((await relate(ada, first, notes, null)).status).toBe(200);

    // The record still says who made each relation and who ended it.
    const database = new DatabaseSync(path.join(installation.dataDirectory, "artifact-server.db"), {
      readOnly: true,
    });
    try {
      expect(database.prepare(`
        SELECT kind, created_by_principal_id AS made, removed_by_principal_id AS ended
        FROM artifact_relations ORDER BY created_at, removed_at
      `).all()).toEqual([
        {ended: ada.id, kind: "continues", made: ada.id},
        {ended: null, kind: "related", made: ada.id},
        {ended: ada.id, kind: "continues", made: grace.id},
      ]);
    } finally {
      database.close();
    }
  });

  test("ART-119-F: a relation never shows that an unseen artifact exists, and only a manager who sees both makes one", async () => {
    const open = await publish(ada, "Open report");
    const secret = await publish(ada, "Secret report", "restricted");
    const other = await publish(grace, "Grace's page");
    expect((await relate(ada, open, secret, "continues")).status).toBe(200);
    expect(await seen(ada, open)).toEqual(["continues Secret report"]);

    // Grace reads the open one and finds no trace, in the list or the history.
    expect(await seen(grace, open)).toEqual([]);
    const history = await client.api(grace, "GET", `/api/v1/artifacts/${open}/actions`);
    expect(z.object({actions: z.array(z.object({action: z.string()}))})
      .parse(await history.json()).actions.map(({action}) => action)).toEqual(["publish"]);

    // Naming the unseen one answers exactly as naming none, to add or to end.
    const answers = await Promise.all([
      relate(grace, other, secret, "related"),
      relate(grace, other, "art_missing", "related"),
      relate(grace, other, secret, null),
      relate(grace, other, "art_missing", null),
      client.api(grace, "GET", `/api/v1/artifacts/${secret}/relations`),
    ].map(async (request) => {
      const response = await request;
      return {error: errorSchema.parse(await response.json()).error.code, status: response.status};
    }));
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
      new Set([JSON.stringify({error: "ARTIFACT_NOT_FOUND", status: 404})]),
    );

    expect((await relate(ada, open, open, "related")).status).toBe(422);
    expect((await relate(ada, open, other, "blocks")).status).toBe(422);

    // Reading an artifact is not enough to say something about it.
    await client.api(ada, "PUT", `/api/v1/artifacts/${secret}/grants/${grace.memberId ?? ""}`);
    expect(await seen(grace, open)).toEqual(["continues Secret report"]);
    expect((await relate(grace, secret, other, "related")).status).toBe(403);

    // A deleted artifact leaves the list, and its relation does not come back.
    await relate(ada, open, other, "related");
    const current = await client.read(grace, other);
    await client.api(grace, "DELETE", `/api/v1/artifacts/${other}`, {
      expectedCurrentVersionId: current.currentVersionId,
    });
    expect(await seen(ada, open)).toEqual(["continues Secret report"]);
  });
});
