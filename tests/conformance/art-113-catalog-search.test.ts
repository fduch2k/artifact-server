import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  type Actor,
  type KeyActor,
  RestrictedAccessClient,
} from "../support/restricted-access.js";
import {publishNew, publishVersion} from "../support/publishing.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const catalogSchema = z.object({
  artifacts: z.array(z.object({
    artifact: z.object({id: z.string(), name: z.string()}).loose(),
    owner: z.object({displayName: z.string()}).loose().nullable(),
    updatedAt: z.string(),
  }).loose()),
  catalog: z.object({
    choice: z.enum(["matching", "narrowing"]),
    propertyCounts: z.object({
      archived: z.number(),
      commented: z.number(),
      mine: z.number(),
      public: z.number(),
    }).strict(),
    tagChoices: z.array(z.object({
      count: z.number(),
      replaces: z.array(z.string()),
      tag: z.string(),
    }).strict()),
    tagChoiceTotal: z.number(),
    total: z.number(),
  }).strict(),
  nextCursor: z.string().nullable(),
}).strict();
type Catalog = z.infer<typeof catalogSchema>;
const mcpListSchema = z.object({
  artifacts: z.array(z.object({name: z.string()}).loose()),
  nextCursor: z.string().nullable(),
  tagChoices: z.array(z.object({count: z.number(), tag: z.string()}).strict()),
  total: z.number(),
}).strict();

/** One artifact to publish before a search. */
interface Page {
  readonly access?: "account_required" | "public_link" | "restricted";
  readonly name: string;
  readonly tags?: readonly string[];
}

describe("catalog search by words, tags, and properties", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let client: RestrictedAccessClient;
  let ada: KeyActor;
  let ben: KeyActor;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    ada = await client.member("Ada", "ada@example.test");
    ben = await client.member("Ben", "ben@example.test");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("ART-113-B: every typed word starts a word of the name or a tag in any order, an exact issue key leads, and pages follow the chosen order", async () => {
    await publishAll(ada, [
      {name: "Database access in production", tags: ["runbook"]},
      {name: "Release notes", tags: ["web_app", "PAY-14"]},
      {name: "Reading PAY-140 traces", tags: ["incident"]},
      {name: "Уроки аварии", tags: ["прод-бд"]},
    ]);

    expect(names(await search(ada, "q=prod+access"))).toEqual(["Database access in production"]);
    expect(names(await search(ada, "q=ACCESS++data"))).toEqual(["Database access in production"]);
    expect(names(await search(ada, "q=run+prod"))).toEqual(["Database access in production"]);
    expect(names(await search(ada, "q=app"))).toEqual(["Release notes"]);
    expect(names(await search(ada, "q=web_app"))).toEqual(["Release notes"]);
    expect(names(await search(ada, `q=${encodeURIComponent("бд авар")}`))).toEqual(["Уроки аварии"]);
    // The newer artifact also matches by prefix, but the exact key leads.
    expect(names(await search(ada, "q=pay-14"))).toEqual([
      "Release notes",
      "Reading PAY-140 traces",
    ]);

    // A new version moves its artifact to the top; creation order stays available.
    const first = (await search(ada, "q=runbook")).artifacts.at(0)?.artifact.id ?? "";
    const current = await client.read(ada, first);
    const next = await publishVersion(server, as(ada), {
      artifactId: first,
      content: "a newer edition",
      expectedCurrentVersionId: current.currentVersionId,
      idempotencyKey: "catalog-newer-edition",
      projectId: current.projectId,
    });
    expect(next.response.status).toBe(201);
    const updated = await everyPage(ada, "limit=1");
    const newest = await everyPage(ada, "limit=1&sort=newest");
    expect(updated).toEqual([
      "Database access in production",
      "Уроки аварии",
      "Reading PAY-140 traces",
      "Release notes",
    ]);
    expect(newest).toEqual([
      "Уроки аварии",
      "Reading PAY-140 traces",
      "Release notes",
      "Database access in production",
    ]);

    // An MCP client asks the same question and gets the same answer.
    const viaMcp = mcpListSchema.parse(
      (await client.mcp(ada, "artifact_list", {query: "pay-14", sort: "updated"})).structured,
    );
    expect(viaMcp.artifacts.map(({name}) => name)).toEqual([
      "Release notes",
      "Reading PAY-140 traces",
    ]);
    expect(viaMcp.total).toBe(2);
  });

  test("ART-113-F: a word inside another word, page contents, an unknown parameter, and a cursor of another list find nothing or are refused", async () => {
    await publishAll(ada, [{name: "Release notes", tags: ["incident"]}]);

    expect(names(await search(ada, "q=lease"))).toEqual([]);
    expect(names(await search(ada, "q=release+missing"))).toEqual([]);
    // Every page contains this text in its body.
    expect(names(await search(ada, "q=doctype"))).toEqual([]);
    expect((await search(ada, "q=lease")).catalog).toMatchObject({tagChoices: [], total: 0});
    // Punctuation alone is no word, so it filters nothing.
    expect(names(await search(ada, "q=--"))).toEqual(["Release notes"]);

    await publishAll(ada, [{name: "Second"}]);
    const listed = await client.api(ada, "GET", "/api/v1/artifacts?limit=1");
    const {nextCursor} = z.object({nextCursor: z.string()}).loose().parse(await listed.json());
    const refused = await Promise.all([
      `cursor=${nextCursor}`,
      "cursor=broken!",
      "limit=101",
      "sort=owner",
      "has=secret",
      "search=release",
      `q=${"a".repeat(201)}`,
    ].map(async (query) =>
      (await client.api(ada, "GET", `/api/v1/catalog?${query}`)).status
    ));
    expect(refused).toEqual(refused.map(() => 422));
    expect((await client.api(null, "GET", "/api/v1/catalog")).status).toBe(401);
  });

  test("ART-114-B: selected tags join with AND, and the server counts what each further choice leaves", async () => {
    await publishAll(ada, [
      {name: "One", tags: ["billing", "incident", "PAY-1"]},
      {name: "Two", tags: ["billing", "incident", "once"]},
      {name: "Three", tags: ["billing", "report"]},
      {access: "public_link", name: "Four", tags: ["report"]},
    ]);
    await publishAll(ben, [{name: "Billing plan", tags: ["incident"]}]);

    const all = (await search(ada, "limit=1")).catalog;
    expect(all).toEqual({
      choice: "narrowing",
      propertyCounts: {archived: 0, commented: 0, mine: 4, public: 1},
      tagChoiceTotal: 3,
      // The issue key and the single-use tag have to be typed.
      tagChoices: [
        {count: 3, replaces: [], tag: "billing"},
        {count: 3, replaces: [], tag: "incident"},
        {count: 2, replaces: [], tag: "report"},
      ],
      total: 5,
    });

    const both = await search(ada, "allTag=billing&allTag=Incident&sort=newest");
    expect(names(both)).toEqual(["Two", "One"]);
    expect(both.catalog.tagChoices).toEqual([]);
    // Every billing result keeps the choices that still split it.
    expect((await search(ada, "allTag=billing")).catalog.tagChoices.map(({count, tag}) =>
      [tag, count]
    )).toEqual([["incident", 2], ["report", 1]]);

    // While a word is typed its tags come first, counted without that word.
    const typed = await search(ada, "q=billing+plan");
    expect(names(typed)).toEqual(["Billing plan"]);
    expect(typed.catalog.choice).toBe("narrowing");
    const half = await search(ada, "q=bill+inc");
    expect(half.catalog.choice).toBe("matching");
    expect(half.catalog.tagChoices).toEqual([
      {count: 3, replaces: ["inc"], tag: "incident"},
      {count: 2, replaces: ["bill"], tag: "billing"},
    ]);
    expect((await search(ada, "q=pay")).catalog.tagChoices)
      .toEqual([{count: 1, replaces: ["pay"], tag: "pay-1"}]);

    expect(names(await search(ada, "has=mine&has=public"))).toEqual(["Four"]);
    expect(names(await search(ben, "has=mine"))).toEqual(["Billing plan"]);
    expect((await search(ben, "has=mine")).artifacts.at(0)?.owner?.displayName).toBe("Ben");
    const viaMcp = mcpListSchema.parse((await client.mcp(ada, "artifact_list", {
      sort: "newest",
      tag: "billing",
    })).structured);
    expect(viaMcp).toMatchObject({
      tagChoices: [{count: 2, tag: "incident"}, {count: 1, tag: "report"}],
      total: 3,
    });
  });

  test("ART-114-F: names, tags, and counts of artifacts the reader may not see never reach the answer", async () => {
    await publishAll(ada, [
      {access: "restricted", name: "Secret plan", tags: ["merger", "report"]},
      {access: "restricted", name: "Secret budget", tags: ["merger", "report"]},
      {name: "Open report", tags: ["report"]},
      {name: "Open page"},
    ]);

    for (const query of ["", "q=secret", "q=merger", "q=mer", "allTag=merger", "allTag=report", "has=mine"]) {
      // eslint-disable-next-line no-await-in-loop
      const seen = await search(ben, query);
      expect(JSON.stringify(seen)).not.toMatch(/secret|"merger"/iu);
      expect(seen.catalog.total).toBe(names(seen).length);
    }
    // One visible use makes the tag single-use for Ben, and shared for Ada.
    expect((await search(ben, "")).catalog.tagChoices).toEqual([]);
    expect((await search(ada, "")).catalog.tagChoices.map(({count, tag}) => [tag, count]))
      .toEqual([["report", 3], ["merger", 2]]);

    const secret = (await search(ada, "q=secret+plan")).artifacts.at(0)?.artifact.id ?? "";
    expect((await client.api(ada, "PUT", `/api/v1/artifacts/${secret}/grants/${ben.memberId ?? ""}`))
      .status).toBe(200);
    expect(names(await search(ben, "q=secret"))).toEqual(["Secret plan"]);
    expect((await client.api(ada, "DELETE", `/api/v1/artifacts/${secret}`, {
      expectedCurrentVersionId: (await client.read(ada, secret)).currentVersionId,
    })).status).toBe(200);
    expect(names(await search(ben, "q=secret"))).toEqual([]);
  });

  function as(actor: KeyActor): TestInstallation {
    return {...installation, apiToken: actor.token};
  }

  async function publishAll(actor: KeyActor, pages: readonly Page[]): Promise<void> {
    for (const page of pages) {
      // Each publication gets its own moment, so the order is known.
      // eslint-disable-next-line no-await-in-loop
      const published = await publishNew(server, as(actor), {
        accessSetting: page.access ?? "account_required",
        content: `<!doctype html><p>${page.name}</p>`,
        idempotencyKey: `catalog-${crypto.randomUUID()}`,
        name: page.name,
        tags: page.tags ?? [],
      });
      expect(published.response.status).toBe(201);
    }
  }

  async function search(actor: Actor, query: string): Promise<Catalog> {
    const response = await client.api(actor, "GET", `/api/v1/catalog?${query}`);
    expect(response.status).toBe(200);
    return catalogSchema.parse(await response.json());
  }

  async function everyPage(actor: Actor, query: string): Promise<string[]> {
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Catalog = await search( // eslint-disable-line no-await-in-loop
        actor,
        cursor === null ? query : `${query}&cursor=${cursor}`,
      );
      found.push(...names(page));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return found;
  }
});

function names(page: Catalog): string[] {
  return page.artifacts.map(({artifact}) => artifact.name);
}

