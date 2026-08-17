const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createChatHandler,
  readConfig,
  validateBody,
} = require("../lib/chatProxy");

function createResponse() {
  return {
    headers: {},
    statusCode: null,
    payload: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

test("configuration requires an HTTP endpoint", () => {
  assert.throws(() => readConfig({}), /LCC_ENDPOINT_URL is not configured/);
  assert.throws(
    () => readConfig({ LCC_ENDPOINT_URL: "not a URL" }),
    /valid URL/
  );
  assert.throws(
    () => readConfig({ LCC_ENDPOINT_URL: "file:///tmp/backend" }),
    /http or https/
  );
  assert.deepEqual(
    readConfig({
      LCC_ENDPOINT_URL: "https://example.com/chat",
      LCC_TOKEN: " secret ",
    }),
    {
      endpoint: "https://example.com/chat",
      token: "secret",
    }
  );
});

test("request body validates question and history", () => {
  assert.equal(validateBody(), "question must be a non-empty string");
  assert.equal(
    validateBody({ question: " ", history: [] }),
    "question must be a non-empty string"
  );
  assert.equal(
    validateBody({ question: "hello", history: null }),
    "history must be an array"
  );
  assert.equal(validateBody({ question: "hello", history: [] }), null);
});

test("handler rejects unsupported methods", async () => {
  const handler = createChatHandler();
  const response = createResponse();

  await handler({ method: "GET" }, response);

  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.Allow, "POST");
  assert.equal(response.payload.result.error, "MethodNotAllowed");
});

test("handler returns a useful configuration error", async () => {
  const handler = createChatHandler({ env: {} });
  const response = createResponse();

  await handler(
    { method: "POST", body: { question: "hello", history: [] } },
    response
  );

  assert.equal(response.statusCode, 503);
  assert.equal(response.payload.result.error, "ConfigurationError");
});

test("handler proxies a valid request without a real network call", async () => {
  let captured;
  const handler = createChatHandler({
    env: {
      LCC_ENDPOINT_URL: "https://example.com/chat",
      LCC_TOKEN: "test-token",
    },
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({ success: "Hello" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const response = createResponse();

  await handler(
    { method: "POST", body: { question: " hello ", history: [] } },
    response
  );

  assert.equal(captured.url, "https://example.com/chat");
  assert.equal(captured.options.headers["X-Api-Key"], "test-token");
  assert.deepEqual(JSON.parse(captured.options.body), {
    question: "hello",
    history: [],
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.result.success, "Hello");
});

test("handler rejects non-JSON and failed upstream responses", async () => {
  const env = { LCC_ENDPOINT_URL: "https://example.com/chat" };
  const nonJson = createChatHandler({
    env,
    fetchImpl: async () =>
      new Response("gateway page", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  });
  const nonJsonResponse = createResponse();
  await nonJson(
    { method: "POST", body: { question: "hello", history: [] } },
    nonJsonResponse
  );
  assert.equal(nonJsonResponse.statusCode, 502);
  assert.equal(
    nonJsonResponse.payload.result.error,
    "InvalidUpstreamResponse"
  );

  const failed = createChatHandler({
    env,
    fetchImpl: async () =>
      new Response(JSON.stringify({ detail: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  });
  const failedResponse = createResponse();
  await failed(
    { method: "POST", body: { question: "hello", history: [] } },
    failedResponse
  );
  assert.equal(failedResponse.statusCode, 502);
  assert.equal(failedResponse.payload.result.message, "Unauthorized");
});
