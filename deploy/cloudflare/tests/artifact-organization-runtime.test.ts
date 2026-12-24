import {createHash} from "node:crypto";
import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterAll, beforeAll, describe, expect, it} from "vitest";
import {unstable_dev, type Unstable_DevWorker} from "wrangler";
import {z} from "zod";

const apiToken = "cloudflare-organize-test-api-token-000001";
const origin = "https://artifacts.example.test";

const uploadPlanSchema = z.object({
  commitUrl: z.url(),
  files: z.array(z.object({uploadUrl: z.url()})).length(1),
});
const publicationSchema = z.object({
  artifact: z.object({id: z.string()}),
  version: z.object({id: z.string()}),
});
const artifactSchema = z.object({
  artifact: z.object({archivedAt: z.string().nullable(), projectId: z.string()}),
});
const listSchema = z.object({
  artifacts: z.array(z.object({artifact: z.object({name: z.string()})})),
});

let persistPath: string;
let worker: Unstable_DevWorker;

beforeAll(async () => {
  persistPath = await mkdtemp(join(tmpdir(), "artifact-server-cloudflare-organize-"));
  worker = await startWorker();
}, 60_000);

afterAll(async () => {
  await worker.stop();
  await rm(persistPath, {force: true, recursive: true});
});

describe("Cloudflare D1 archive and move", () => {
  it("archives and moves an artifact saved before either existed, with its comments and retry keys", async () => {
    const team = z.object({project: z.object({id: z.string()})}).parse(
      await (await send("POST", "/api/v1/projects", {name: "Team"})).json(),
    ).project.id;
    const here = await publish("Here", "prj_default");
    const there = await publish("There", team);
    const path = `/api/v1/artifacts/${here.artifact.id}`;
    const thread = z.object({thread: z.object({id: z.string()})}).parse(await (await send(
      "POST", `${path}/versions/${here.version.id}/comments`, {body: "Stays with it."},
    )).json()).thread.id;
    await send("POST", `${path}/comments/${thread}/replies`, {body: "Agreed."});

    await worker.stop();
    await returnToPreviousSchema();
    worker = await startWorker();

    // A relation reads from both sides, and saying it again adds nothing.
    const relation = `${path}/relations/${there.artifact.id}`;
    await send("PUT", relation, {relation: "continues"});
    await send("PUT", relation, {relation: "continues"});
    expect(await relations(there.artifact.id)).toEqual(["continued_by Here"]);

    const archived = await send("PATCH", `${path}/archived`, {archived: true});
    expect(artifactSchema.parse(await archived.json()).artifact.archivedAt).not.toBeNull();
    expect(await names("artifacts")).toEqual([]);
    expect(await names("artifacts?archived=include")).toEqual(["Here"]);
    expect(await names("catalog?has=archived")).toEqual(["Here"]);
    expect((await send("PATCH", `${path}/archived`, {archived: false})).status).toBe(200);

    const moved = await send(
      "POST", "/api/v1/artifacts/move", {artifactIds: [here.artifact.id, "art_missing"], projectId: team},
    );
    expect(await moved.json()).toMatchObject({results: [
      {projectId: team, status: "moved"},
      {error: {code: "ARTIFACT_NOT_FOUND"}, status: "refused"},
    ]});
    expect(artifactSchema.parse(await (await read(path)).json()).artifact)
      .toEqual({archivedAt: null, projectId: team});
    expect(await relations(here.artifact.id)).toEqual(["continues There"]);
    await send("PUT", relation, {relation: "related"});
    expect(await relations(there.artifact.id)).toEqual(["related Here"]);
    await send("DELETE", relation, {});
    expect(await relations(there.artifact.id)).toEqual([]);
    const comment = await (await read(`${path}/comments/${thread}`)).text();
    expect(comment).toContain("Stays with it.");
    expect(comment).toContain("Agreed.");
    expect((await publish("There", team)).artifact.id).toBe(there.artifact.id);
    expect((await names(`artifacts?projectId=${team}`)).toSorted()).toEqual(["Here", "There"]);
  }, 60_000);
});

/** Undo this release's D1 migration, leaving the rows a version 13 server saved. */
async function returnToPreviousSchema(): Promise<void> {
  const files = await readdir(persistPath, {recursive: true});
  let returned = false;
  for (const filename of files.filter((file) => file.endsWith(".sqlite"))) {
    const database = new DatabaseSync(join(persistPath, filename));
    try {
      const actions = database.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'actions'",
      ).get();
      if (actions === undefined) continue;
      const {sql} = z.object({sql: z.string()}).parse(actions);
      const previous = sql
        .replace(/CREATE TABLE "?actions"?/u, "CREATE TABLE actions_previous")
        .replace("'archive', 'unarchive', 'move'", "'delete'");
      expect(previous).not.toContain("'unarchive'");
      database.exec(`
        PRAGMA foreign_keys = OFF;
        DROP TABLE artifact_relations;
        ALTER TABLE artifacts DROP COLUMN archived_at;
        ${previous};
        INSERT INTO actions_previous SELECT * FROM actions;
        DROP TABLE actions;
        ALTER TABLE actions_previous RENAME TO actions;
        UPDATE artifact_server_schema SET version = 13 WHERE component = 'runtime';
      `);
      returned = true;
    } finally {
      database.close();
    }
  }
  expect(returned).toBe(true);
}

async function publish(name: string, projectId: string) {
  const bytes = new TextEncoder().encode(`<p>${name}</p>`);
  const plan = uploadPlanSchema.parse(await (await send("POST", "/api/v1/uploads", {
    entryPath: "index.html",
    files: [{
      mediaType: "text/html",
      path: "index.html",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
    }],
    projectId,
    routingMode: "static",
  })).json());
  const uploadUrl = plan.files[0]?.uploadUrl;
  if (uploadUrl === undefined) throw new Error("The upload plan is empty.");
  await worker.fetch(uploadUrl, {
    body: bytes, headers: {Authorization: `Bearer ${apiToken}`}, method: "PUT",
  });
  const committed = await worker.fetch(plan.commitUrl, {
    body: JSON.stringify({target: {accessSetting: "account_required", kind: "new_artifact", name}}),
    headers: mutationHeaders("organize-same-key-in-two-projects"),
    method: "POST",
  });
  return publicationSchema.parse(await committed.json());
}

async function relations(artifactId: string): Promise<string[]> {
  return z.object({relations: z.array(z.object({
    artifact: z.object({name: z.string()}), relation: z.string(),
  }))}).parse(await (await read(`/api/v1/artifacts/${artifactId}/relations`)).json())
    .relations.map(({artifact, relation}) => `${relation} ${artifact.name}`);
}

async function names(query: string): Promise<string[]> {
  return listSchema.parse(await (await read(`/api/v1/${query}`)).json())
    .artifacts.map(({artifact}) => artifact.name);
}

function read(path: string) {
  return worker.fetch(`${origin}${path}`, {headers: {Authorization: `Bearer ${apiToken}`}});
}

type JsonValue = boolean | null | number | string | readonly JsonValue[] | {readonly [key: string]: JsonValue};
type RequestBody = {readonly [key: string]: JsonValue};

function send(method: string, path: string, body: RequestBody) {
  return worker.fetch(`${origin}${path}`, {
    body: JSON.stringify(body), headers: mutationHeaders(crypto.randomUUID()), method,
  });
}

function mutationHeaders(idempotencyKey: string) {
  return {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };
}

function startWorker(): Promise<Unstable_DevWorker> {
  return unstable_dev("src/worker.ts", {
    bundle: true,
    config: "wrangler.test.jsonc",
    compatibilityDate: "2026-08-15",
    compatibilityFlags: ["nodejs_compat"],
    experimental: {
      d1Databases: [{
        binding: "ARTIFACT_SERVER_D1_DATABASE",
        database_id: "artifact-server-test-d1",
        database_name: "artifact-server-test-d1",
      }],
      disableExperimentalWarning: true,
      disableDevRegistry: true,
      testScheduled: true,
      watch: false,
    },
    inspect: false,
    local: true,
    logLevel: "error",
    persist: true,
    persistTo: persistPath,
    r2: [{
      binding: "ARTIFACT_SERVER_R2_BUCKET",
      bucket_name: "artifact-server-test-r2",
    }],
    vars: {
      ARTIFACT_SERVER_API_TOKEN: apiToken,
      ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL: "administrator@example.test",
      ARTIFACT_SERVER_CONTENT_DOMAIN: "content.example.test",
      ARTIFACT_SERVER_INSTALLATION_ID: "cloudflare-organize-test",
      ARTIFACT_SERVER_OIDC_CLIENT_ID: "cloudflare-organize-test",
      ARTIFACT_SERVER_OIDC_ISSUER: "https://identity.example.test",
      ARTIFACT_SERVER_ORIGIN: origin,
      ARTIFACT_SERVER_QUALIFICATION_MODE: "enabled",
      ARTIFACT_SERVER_REQUEST_LOG_SAMPLE_RATE: "0",
    },
  });
}
