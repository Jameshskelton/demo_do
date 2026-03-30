export const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "summary", "keywords", "entities"],
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    keywords: {
      type: "array",
      items: { type: "string" }
    },
    entities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "type"],
        properties: {
          name: { type: "string" },
          type: { type: "string" }
        }
      }
    }
  }
} as const;

