// Hand-written OpenAPI description of the public REST API (/api/v1), served by Swagger UI at /docs.
const contact = { type: "object", properties: { id: { type: "integer" }, name: { type: "string" }, phone: { type: "string" }, email: { type: "string" }, company: { type: "string" }, stage: { type: "string" }, tags: { type: "string" }, opted_in: { type: "integer" } } };
const ok = (schema: object) => ({ 200: { description: "OK", content: { "application/json": { schema } } }, 401: { description: "Missing or invalid API key" } });
export const openApiDoc = {
  openapi: "3.0.3",
  info: { title: "WhatsApp CRM Lite API", version: "1.0.0", description: "Create an API key in Settings → API keys and send it as `Authorization: Bearer <key>`." },
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  security: [{ bearer: [] }],
  paths: {
    "/api/v1/contacts": {
      get: { summary: "List contacts", parameters: [{ name: "q", in: "query", schema: { type: "string" } }, { name: "stage", in: "query", schema: { type: "string" } }, { name: "offset", in: "query", schema: { type: "integer" } }], responses: ok({ type: "object", properties: { items: { type: "array", items: contact } } }) },
      post: { summary: "Create or update a contact by phone", requestBody: { content: { "application/json": { schema: { type: "object", required: ["phone"], properties: { phone: { type: "string", example: "971501234567" }, name: { type: "string" }, email: { type: "string" }, company: { type: "string" }, stage: { type: "string" }, tags: { type: "array", items: { type: "string" } }, opted_in: { type: "boolean" } } } } } }, responses: ok({ type: "object", properties: { id: { type: "integer" }, created: { type: "boolean" } } }) },
    },
    "/api/v1/contacts/{id}/messages": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
      get: { summary: "List a contact's messages", responses: ok({ type: "object" }) },
      post: { summary: "Send a message (text inside the 24h window, otherwise a template)", requestBody: { content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" }, template_id: { type: "integer" }, params: { type: "array", items: { type: "string" } } } } } } }, responses: { ...ok({ type: "object" }), 422: { description: "Not sent (window closed, opted out, limit reached…)" } } },
    },
  },
};
