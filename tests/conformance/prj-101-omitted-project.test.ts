import {createHash} from "node:crypto";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  createStagedUpload,
  publishNew,
  publishVersion,
  uploadEveryStagedFile,
} from "../support/publishing.js";
import {RestrictedAccessClient, type KeyActor} from "../support/restricted-access.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const projectSchema = z.object({id: z.string(), isDefault: z.boolean(), name: z.string()});
const projectListSchema = z.object({projects: z.array(projectSchema)});
const listedSchema = z.object({
  artifacts: z.array(z.object({artifact: z.object({id: z.string(), projectId: z.string()})})),
});
const uploadPlanSchema = z.object({
  projectId: z.string(),
  uploadGrant: z.object({token: z.string()}),
  uploadId: z.string(),
  uploads: z.array(z.object({uploadUrl: z.string()})).optional(),
  files: z.array(z.object({uploadUrl: z.string()})).optional(),
});
const publishedSchema = z.object({
  artifact: z.object({id: z.string(), projectId: z.string()}),
  version: z.object({id: z.string(), number: z.number()}),
});

describe("requests without a project", () => {
  let client: RestrictedAccessClient;
  let installation: TestInstallation;
  let secondProject: string;
  let server: RunningTestServer;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    const created = await client.api(client.administrator, "POST", "/api/v1/projects", {name: "Second"});
    if (created.status !== 201) {
      throw new Error(`Creating a project failed with ${created.status}.`);
    }
    secondProject = z.object({project: projectSchema}).parse(await created.json()).project.id;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  function publish(name: string, projectId?: string, token?: string) {
    const input = {
      accessSetting: "account_required" as const,
      content: `<p>${name}</p>`,
      idempotencyKey: `omitted-project-${name.replaceAll(" ", "-")}`,
      name,
    };
    return publishNew(
      server,
      token === undefined ? installation : {...installation, apiToken: token},
      projectId === undefined ? input : {...input, projectId},
    );
  }

  test("PRJ-101-B: new work goes to the default project, and work on an artifact finds its project", async () => {
    expect.hasAssertions();
    const ada = await client.member("Ada", "ada@example.test");
    const unnamed = (await publish("Unnamed project", undefined, ada.token)).body;
    const named = (await publish("Named project", secondProject, ada.token)).body;
    expect([unnamed.artifact.projectId, named.artifact.projectId]).toEqual(["prj_default", secondProject]);

    // Lists: the default project, marked as such over both interfaces.
    const listed = listedSchema.parse(await (await client.api(ada, "GET", "/api/v1/artifacts")).json());
    expect(listed.artifacts.map(({artifact}) => artifact)).toEqual([
      {id: unnamed.artifact.id, projectId: "prj_default"},
    ]);
    const marked = [
      {id: "prj_default", isDefault: true},
      {id: secondProject, isDefault: false},
    ];
    const overHttp = projectListSchema.parse(await (await client.api(ada, "GET", "/api/v1/projects")).json());
    const overMcp = projectListSchema.parse((await client.mcp(ada, "project_list", {})).structured);
    for (const {projects} of [overHttp, overMcp]) {
      expect(projects.map(({id, isDefault}) => ({id, isDefault}))).toEqual(expect.arrayContaining(marked));
    }

    // Everything about the second project's artifact, without naming it.
    const target = `/api/v1/artifacts/${named.artifact.id}`;
    expect((await client.read(ada, named.artifact.id)).projectId).toBe(secondProject);
    const next = await publishVersion(server, {...installation, apiToken: ada.token}, {
      artifactId: named.artifact.id,
      content: "<p>Second version</p>",
      expectedCurrentVersionId: named.version.id,
      idempotencyKey: "omitted-project-second-version",
    });
    expect(next.response.status).toBe(201);
    expect(next.body.artifact.projectId).toBe(secondProject);
    expect(next.body.version.number).toBe(2);
    const versionId = next.body.version.id;
    const answers = await Promise.all([
      client.api(ada, "GET", `${target}/versions`),
      client.api(ada, "GET", `${target}/actions`),
      client.api(ada, "GET", `${target}/comparisons?fromVersionId=${named.version.id}&toVersionId=${versionId}`),
      client.api(ada, "POST", `${target}/versions/${versionId}/comments`, {body: "Found it."}),
      client.api(ada, "GET", `${target}/comments`),
    ]);
    expect(answers.map(({status}) => status)).toEqual([200, 200, 200, 201, 200]);
    const tagged = await client.api(ada, "PATCH", `${target}/tags`, {
      expectedCurrentVersionId: versionId, tags: ["found"],
    });
    expect(tagged.status).toBe(200);
  });

  test("an agent that names no project publishes over MCP to the default project and adds a version to an artifact elsewhere", async () => {
    expect.hasAssertions();
    const ada = await client.member("Ada", "ada@example.test");
    const created = await publishOverMcp(ada, "<p>From an agent</p>", {
      accessSetting: "account_required", kind: "new_artifact", name: "From an agent",
    });
    expect(created.artifact.projectId).toBe("prj_default");
    const named = (await publish("Agent target", secondProject, ada.token)).body;
    const version = await publishOverMcp(ada, "<p>Agent update</p>", {
      artifactId: named.artifact.id, expectedCurrentVersionId: named.version.id, kind: "new_version",
    });
    expect(version).toMatchObject({
      artifact: {id: named.artifact.id, projectId: secondProject}, version: {number: 2},
    });
  });

  test("PRJ-101-F: a named project is kept, hidden artifacts stay hidden, and archiving still stops work", async () => {
    expect.hasAssertions();
    const ada = await client.member("Ada", "ada@example.test");
    const grace = await client.member("Grace", "grace@example.test");
    const named = (await publish("Kept project", secondProject, ada.token)).body;
    const target = `/api/v1/artifacts/${named.artifact.id}`;
    expect((await client.api(ada, "GET", `${target}?projectId=prj_default`)).status).toBe(404);
    expect((await client.api(ada, "PATCH", `${target}/access`, {
      accessSetting: "restricted", expectedCurrentVersionId: named.version.id,
    })).status).toBe(200);
    const [hidden, missing] = await Promise.all([target, "/api/v1/artifacts/art_missing"].map(
      async (path) => {
        const answer = await client.api(grace, "GET", path);
        return {body: await answer.text(), status: answer.status};
      },
    ));
    expect(hidden).toEqual(missing);
    expect(hidden?.status).toBe(404);

    const refused = await client.api(client.administrator, "POST", "/api/v1/projects/prj_default/archive");
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("cannot be archived");
    expect((await client.api(client.administrator, "POST", `/api/v1/projects/${secondProject}/archive`)).status)
      .toBe(200);
    // An archived project still reads, and refuses new versions and comments.
    expect((await client.api(ada, "GET", target)).status).toBe(200);
    const comment = await client.api(ada, "POST", `${target}/versions/${named.version.id}/comments`, {body: "Late."});
    expect(comment.status).toBe(409);
    const file = {
      bytes: new TextEncoder().encode("<p>Late</p>"), mediaType: "text/html; charset=utf-8", path: "index.html",
    };
    const adaInstallation = {...installation, apiToken: ada.token};
    const upload = (await createStagedUpload(server, adaInstallation, file.path, [file])).body;
    await uploadEveryStagedFile(adaInstallation, upload, [file]);
    const late = await fetch(upload.commitUrl, {
      body: JSON.stringify({target: {
        artifactId: named.artifact.id, expectedCurrentVersionId: named.version.id, kind: "new_version",
      }}),
      headers: client.headersFor(ada, {idempotencyKey: "omitted-project-late-version", json: true}),
      method: "POST",
    });
    expect(late.status).toBe(409);
    expect(await late.text()).toContain("PROJECT_ARCHIVED");
  });

  /** Publish one page through the MCP upload plan, never naming a project. */
  async function publishOverMcp(
    actor: KeyActor,
    content: string,
    target: Readonly<Record<string, string>>,
  ): Promise<z.infer<typeof publishedSchema>> {
    const bytes = new TextEncoder().encode(content);
    const plan = uploadPlanSchema.parse((await client.mcp(actor, "artifact_create_upload", {
      entryPath: "index.html",
      files: [{
        mediaType: "text/html; charset=utf-8",
        path: "index.html",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
      }],
    })).structured);
    const uploadUrl = (plan.files ?? plan.uploads)?.[0]?.uploadUrl;
    if (uploadUrl === undefined) throw new Error("The upload plan has no file.");
    expect((await fetch(uploadUrl, {
      body: bytes, headers: {Authorization: `Bearer ${plan.uploadGrant.token}`}, method: "PUT",
    })).status).toBe(200);
    const committed = await client.mcp(actor, "artifact_commit_upload", {
      idempotencyKey: `omitted-project-${crypto.randomUUID()}`, target, uploadId: plan.uploadId,
    });
    expect(committed.isError).toBe(false);
    return publishedSchema.parse(committed.structured);
  }
});
