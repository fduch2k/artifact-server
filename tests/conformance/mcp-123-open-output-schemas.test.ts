/**
 * MCP-123 — an upgrade does not break the MCP sessions already open. A client
 * checks results against the output schemas it read when it connected, so those
 * schemas must admit a field that a later release adds (ADR 0155). The later
 * release is played by the real server with fields added to its answers in
 * transit.
 */

import {Client, StreamableHTTPClientTransport} from "@modelcontextprotocol/client";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {openOutputSchema} from "../../src/mcp/open-output-schema.js";
import {publishNew, type PublishResponse} from "../support/publishing.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

type Era = "legacy" | "modern";

const eras: readonly Era[] = ["modern", "legacy"];
const requestTextSchema = z.string().catch("");
const laterAnswerSchema = z.object({
  artifact: z.object({id: z.string(), laterField: z.literal("new")}).loose(),
  laterSection: z.literal("new"),
}).loose();

describe("MCP output schemas across an upgrade", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let published: PublishResponse;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    published = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Upgrade</title>",
      idempotencyKey: "mcp-123-publish-artifact",
      name: "Upgrade report",
    })).body;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("MCP-123-B: no advertised output schema closes an object, and a client that listed the tools accepts an answer with fields a later release added, in both protocol eras", async () => {
    expect.hasAssertions();
    await Promise.all(eras.map((era) => withClient(era, addLaterFields, async (client) => {
      const {tools} = await client.listTools();
      const structured = tools.filter((tool) => tool.outputSchema !== undefined);
      expect(structured.length).toBeGreaterThan(20);
      expect(
        structured
          .filter((tool) =>
            JSON.stringify(tool.outputSchema).includes('"additionalProperties":false')
          )
          .map((tool) => tool.name),
      ).toEqual([]);

      const answer = await getArtifact(client);
      expect(answer.isError).not.toBe(true);
      expect(laterAnswerSchema.parse(answer.structuredContent).artifact.id)
        .toBe(published.artifact.id);
    })));
  });

  test("MCP-123-F: the client still refuses an answer without a declared field, and the server's own check still refuses an undeclared one", async () => {
    expect.hasAssertions();
    await Promise.all(eras.map((era) => withClient(era, dropArtifact, async (client) => {
      await client.listTools();
      await expect(getArtifact(client)).rejects.toThrow(/output schema/u);
    })));

    const closed = z.object({artifact: z.object({id: z.string()}).strict()}).strict();
    const checked = openOutputSchema(closed)["~standard"];
    expect(await checked.validate({artifact: {id: "art_1"}}))
      .not.toHaveProperty("issues");
    expect(await checked.validate({artifact: {id: "art_1", undeclared: true}}))
      .toHaveProperty("issues");
  });

  function getArtifact(client: Client) {
    return client.callTool({
      arguments: {
        artifactId: published.artifact.id,
        projectId: published.artifact.projectId,
      },
      name: "artifact_get",
    });
  }

  async function withClient(
    era: Era,
    changeAnswer: (body: string) => string,
    use: (client: Client) => Promise<void>,
  ): Promise<void> {
    const client = new Client(
      {name: `mcp-123-${era}-client`, version: "1"},
      {versionNegotiation: {mode: era === "legacy" ? "legacy" : {pin: "2026-07-28"}}},
    );
    const transport = new StreamableHTTPClientTransport(
      new URL(`${server.baseUrl}/mcp`),
      {
        authProvider: {token: async () => installation.apiToken},
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          const request = requestTextSchema.parse(init?.body);
          if (!request.includes('"tools/call"')) return response;
          const headers = new Headers(response.headers);
          headers.delete("content-length");
          return new Response(changeAnswer(await response.text()), {
            headers,
            status: response.status,
          });
        },
      },
    );
    try {
      await client.connect(transport);
      await use(client);
    } finally {
      await client.close();
    }
  }
});

function addLaterFields(body: string): string {
  return body
    .replace('"structuredContent":{', '"structuredContent":{"laterSection":"new",')
    .replace('"artifact":{', '"artifact":{"laterField":"new",');
}

function dropArtifact(body: string): string {
  return body.replace('"artifact":{', '"renamed":{');
}
