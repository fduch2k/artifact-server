import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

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

const moveSchema = z.object({
  results: z.array(z.object({
    artifactId: z.string(),
    error: z.object({code: z.string()}).optional(),
    projectId: z.string().optional(),
    status: z.enum(["moved", "refused"]),
  })),
});
const projectSchema = z.object({project: z.object({id: z.string()})});
const agentSchema = z.object({agent: z.object({id: z.string()})});
const threadSchema = z.object({thread: z.object({id: z.string()})});
const actionsSchema = z.object({
  actions: z.array(z.object({action: z.string(), projectId: z.string()})),
});

describe("moving artifacts between projects", () => {
  let ada: KeyActor;
  let client: RestrictedAccessClient;
  let grace: KeyActor;
  let installation: TestInstallation;
  let server: RunningTestServer;
  let team: string;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    ada = await client.member("Ada", "ada@example.test");
    grace = await client.member("Grace", "grace@example.test");
    team = await createProject("Team");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  async function createProject(name: string): Promise<string> {
    const created = await client.api(client.administrator, "POST", "/api/v1/projects", {name});
    return projectSchema.parse(await created.json()).project.id;
  }

  async function publish(
    name: string,
    options: {
      readonly accessSetting?: "public_link" | "restricted";
      readonly key?: string;
      readonly projectId?: string;
    } = {},
  ) {
    return (await publishNew(server, {...installation, apiToken: ada.token}, {
      accessSetting: options.accessSetting ?? "account_required",
      content: `<p>${name}</p>`,
      idempotencyKey: options.key ?? `move-publish-${name.replaceAll(" ", "-")}`,
      name,
      projectId: options.projectId ?? "prj_default",
      tags: ["payments"],
    })).body;
  }

  async function comment(artifactId: string, versionId: string, key: string): Promise<string> {
    const answer = await client.api(
      ada, "POST", `/api/v1/artifacts/${artifactId}/versions/${versionId}/comments`,
      {body: `Comment ${key}`}, {idempotencyKey: key},
    );
    return threadSchema.parse(await answer.json()).thread.id;
  }

  async function move(actor: Actor, artifactIds: readonly string[], projectId: string, key?: string) {
    const answer = await client.api(
      actor, "POST", "/api/v1/artifacts/move", {artifactIds, projectId},
      key === undefined ? {} : {idempotencyKey: key},
    );
    return {results: answer.status === 200
      ? moveSchema.parse(await answer.json()).results
      : [], status: answer.status};
  }

  function database(): DatabaseSync {
    return new DatabaseSync(join(installation.dataDirectory, "artifact-server.db"));
  }

  test("PRJ-102-B: a moved artifact keeps its links, versions, comments, tags, access, and history, and several move at once", async () => {
    expect.hasAssertions();
    const first = await publish("First report", {accessSetting: "restricted"});
    const second = await publish("Second report", {accessSetting: "public_link"});
    const path = `/api/v1/artifacts/${first.artifact.id}`;
    await client.api(ada, "PUT", `${path}/grants/${grace.memberId ?? ""}`);
    const thread = await comment(first.artifact.id, first.version.id, "move-comment-number-one");
    await client.api(
      ada, "POST", `${path}/comments/${thread}/replies`, {body: "Agreed."},
    );

    const key = "move-two-reports-at-once";
    const moved = await move(ada, [first.artifact.id, second.artifact.id], team, key);
    expect(moved.results).toEqual([
      {artifactId: first.artifact.id, projectId: team, status: "moved"},
      {artifactId: second.artifact.id, projectId: team, status: "moved"},
    ]);
    // The same request again, and a move to where it already is, change nothing.
    expect(await move(ada, [first.artifact.id, second.artifact.id], team, key)).toEqual(moved);

    expect(await client.listedNames(ada)).toEqual([]);
    expect((await client.listedNames(ada, `?projectId=${team}`)).toSorted())
      .toEqual(["First report", "Second report"]);
    expect(await client.read(grace, first.artifact.id)).toMatchObject({
      accessSetting: "restricted",
      currentVersionId: first.version.id,
      ownerPrincipalId: first.artifact.ownerPrincipalId,
      projectId: team,
      tags: ["payments"],
    });
    const page = await fetchVersion(server, second.links.version);
    expect(await page.text()).toContain("Second report");
    const comments = await (await client.api(grace, "GET", `${path}/comments/${thread}`)).text();
    expect(comments).toContain("Comment move-comment-number-one");
    expect(comments).toContain("Agreed.");
    const history = actionsSchema.parse(
      await (await client.api(ada, "GET", `${path}/actions`)).json(),
    ).actions;
    expect(history.filter(({action}) => action === "move")).toHaveLength(1);
    expect(new Set(history.map(({projectId}) => projectId))).toEqual(new Set([team]));

    // It is a normal artifact of its new project, and can come back over MCP.
    const next = await publishVersion(server, {...installation, apiToken: ada.token}, {
      artifactId: first.artifact.id,
      content: "<p>Second version</p>",
      expectedCurrentVersionId: first.version.id,
      idempotencyKey: "move-next-version-key",
      projectId: team,
    });
    expect(next.response.status).toBe(201);
    const back = await client.mcp(ada, "artifact_move", {
      artifactIds: [first.artifact.id],
      idempotencyKey: "move-back-over-mcp-key",
      projectId: "prj_default",
    });
    expect(moveSchema.parse(back.structured).results).toEqual([
      {artifactId: first.artifact.id, projectId: "prj_default", status: "moved"},
    ]);
    expect((await client.read(ada, first.artifact.id)).projectId).toBe("prj_default");
  });

  test("retry keys both projects have used stay with the project they were used in", async () => {
    expect.hasAssertions();
    const key = "same-key-in-two-projects";
    const here = await publish("Here", {key});
    const there = await publish("There", {key, projectId: team});
    await comment(here.artifact.id, here.version.id, "same-comment-key-twice");
    await comment(there.artifact.id, there.version.id, "same-comment-key-twice");

    expect((await move(ada, [here.artifact.id], team)).results[0]?.status).toBe("moved");

    // Repeating the target project's publication still answers with its artifact.
    const repeated = await publish("There", {key, projectId: team});
    expect(repeated.artifact.id).toBe(there.artifact.id);
    expect((await client.listedNames(ada, `?projectId=${team}`)).toSorted()).toEqual(["Here", "There"]);
    const comments = await client.api(ada, "GET", `/api/v1/artifacts/${here.artifact.id}/comments`);
    expect(await comments.text()).toContain("Comment same-comment-key-twice");
  });

  test("PRJ-102-F: a move that may not or cannot finish leaves the artifact whole where it was", async () => {
    expect.hasAssertions();
    const hidden = await publish("Hidden report", {accessSetting: "restricted"});
    const held = await publish("Held report");
    const broken = await publish("Broken report");
    const free = await publish("Free report");
    const thread = await comment(held.artifact.id, held.version.id, "move-held-comment-key");
    await comment(broken.artifact.id, broken.version.id, "move-broken-comment-key");
    const registered = await client.api(ada, "POST", "/api/v1/agents", {
      connectionKey: "move-test-agent",
      displayName: "Agent",
      kind: "pi",
      workingDirectory: "/work",
    });
    const {agent} = agentSchema.parse(await registered.json());
    const sent = await client.api(
      ada, "POST", "/api/v1/agent-dispatches?projectId=prj_default",
      {agentId: agent.id, threadIds: [thread]},
    );
    expect(sent.status).toBe(201);

    // A stranger learns nothing; a held artifact stays and the others still move.
    const foreign = await move(grace, [hidden.artifact.id, "art_missing"], team);
    expect(foreign.results.map(({error}) => error?.code))
      .toEqual(["ARTIFACT_NOT_FOUND", "ARTIFACT_NOT_FOUND"]);
    const mixed = await move(ada, [held.artifact.id, free.artifact.id], team);
    expect(mixed.results).toMatchObject([
      {error: {code: "ARTIFACT_MOVE_REFUSED"}, status: "refused"},
      {projectId: team, status: "moved"},
    ]);

    // Storage failing at the last table undoes everything before it.
    const sqlite = database();
    sqlite.exec(`CREATE TRIGGER break_move BEFORE UPDATE OF project_id ON comment_threads
      BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`);
    const failed = await client.api(
      ada, "POST", "/api/v1/artifacts/move", {artifactIds: [broken.artifact.id], projectId: team},
    );
    const outcome = await failed.text();
    sqlite.exec("DROP TRIGGER break_move");
    const places = sqlite.prepare(`
      SELECT project_id AS projectId FROM artifacts WHERE id = :id
      UNION SELECT project_id FROM versions WHERE artifact_id = :id
      UNION SELECT project_id FROM actions WHERE artifact_id = :id
      UNION SELECT project_id FROM comment_threads WHERE artifact_id = :id
    `).all({id: broken.artifact.id});
    sqlite.close();
    expect(outcome).not.toContain("disk trouble");
    expect(outcome).not.toContain("\"moved\"");
    expect(places).toEqual([expect.objectContaining({projectId: "prj_default"})]);
    expect((await move(ada, [broken.artifact.id], team)).results[0]?.status).toBe("moved");

    // An archived or unknown project takes nothing.
    const closed = await createProject("Closed");
    await client.api(client.administrator, "POST", `/api/v1/projects/${closed}/archive`);
    expect((await move(ada, [free.artifact.id], closed)).status).toBe(409);
    expect((await move(ada, [free.artifact.id], "prj_missing")).status).toBe(404);
    expect((await client.read(ada, free.artifact.id)).projectId).toBe(team);
  });
});
