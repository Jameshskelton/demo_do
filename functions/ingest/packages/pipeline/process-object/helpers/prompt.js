export function buildPromptPayload({
  input,
  contentType,
  documentText
}) {
  return {
    task: "extract_structured_summary",
    schema_version: "v1",
    source: {
      bucket: input.bucket,
      key: input.key,
      content_type: contentType
    },
    document: {
      text: documentText
    },
    output_schema: {
      title: "string",
      summary: "string",
      keywords: ["string"],
      entities: [
        {
          name: "string",
          type: "string"
        }
      ]
    }
  };
}

export function buildChatMessages(promptPayload) {
  return [
    {
      role: "system",
      content:
        "You extract structured summaries from documents. Return valid JSON only. Do not use markdown fences. The JSON must exactly include: title (string), summary (string), keywords (array of strings), entities (array of {name,type})."
    },
    {
      role: "user",
      content: JSON.stringify(promptPayload)
    }
  ];
}

