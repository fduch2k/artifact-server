import type {StandardSchemaWithJSON} from "@modelcontextprotocol/server";
import {z} from "zod";

const jsonSchemaObjectSchema = z.record(z.string(), z.json());

/**
 * Advertise an output schema that admits fields added later.
 *
 * A client keeps the schema it read when it connected and checks every result
 * against it, so a closed object would make it refuse the first answer that
 * carries a new field although the server has already done the work. The server
 * still checks its own results against the schema as written.
 */
export function openOutputSchema(
  schema: StandardSchemaWithJSON,
): StandardSchemaWithJSON {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        input: (options) => standard.jsonSchema.input(options),
        output: (options) => withOpenObjects(standard.jsonSchema.output(options)),
      },
    },
  };
}

/** Drop `additionalProperties: false` at every depth of one JSON Schema. */
function withOpenObjects(
  schema: ReturnType<StandardSchemaWithJSON["~standard"]["jsonSchema"]["output"]>,
): z.infer<typeof jsonSchemaObjectSchema> {
  return jsonSchemaObjectSchema.parse(JSON.parse(
    JSON.stringify(schema),
    (keyword, value) =>
      keyword === "additionalProperties" && value === false ? undefined : value,
  ));
}
