const REQUEST_TIMEOUT_MS = 30_000;

class ConfigurationError extends Error {}

function readConfig(env) {
  const rawEndpoint = env.LCC_ENDPOINT_URL;
  if (!rawEndpoint) {
    throw new ConfigurationError(
      "LCC_ENDPOINT_URL is not configured. Copy .env.local.example to .env.local."
    );
  }

  let endpoint;
  try {
    endpoint = new URL(rawEndpoint);
  } catch {
    throw new ConfigurationError("LCC_ENDPOINT_URL must be a valid URL.");
  }

  if (!["http:", "https:"].includes(endpoint.protocol)) {
    throw new ConfigurationError(
      "LCC_ENDPOINT_URL must use the http or https protocol."
    );
  }

  return {
    endpoint: endpoint.toString(),
    token: env.LCC_TOKEN?.trim() || null,
  };
}

function validateBody(body) {
  if (!body || typeof body.question !== "string" || !body.question.trim()) {
    return "question must be a non-empty string";
  }
  if (!Array.isArray(body.history)) {
    return "history must be an array";
  }
  return null;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    result: {
      error: code,
      message,
    },
  });
}

function createChatHandler({
  fetchImpl = global.fetch,
  env = process.env,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  return async function chatHandler(req, res) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return sendError(res, 405, "MethodNotAllowed", "Use POST /api/chat.");
    }

    const bodyError = validateBody(req.body);
    if (bodyError) {
      return sendError(res, 400, "InvalidRequest", bodyError);
    }

    let config;
    try {
      config = readConfig(env);
    } catch (error) {
      if (error instanceof ConfigurationError) {
        return sendError(res, 503, "ConfigurationError", error.message);
      }
      throw error;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers = { "Content-Type": "application/json" };
      if (config.token) {
        headers["X-Api-Key"] = config.token;
      }

      const response = await fetchImpl(config.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          question: req.body.question.trim(),
          history: req.body.history,
        }),
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        return sendError(
          res,
          502,
          "InvalidUpstreamResponse",
          "The LangChain backend did not return JSON."
        );
      }

      const data = await response.json();
      if (!response.ok) {
        return sendError(
          res,
          502,
          "UpstreamError",
          data?.detail || data?.message || `Backend returned ${response.status}.`
        );
      }

      return res.status(200).json({ result: data });
    } catch (error) {
      if (error?.name === "AbortError") {
        return sendError(
          res,
          504,
          "UpstreamTimeout",
          "The LangChain backend timed out."
        );
      }
      return sendError(
        res,
        502,
        "UpstreamUnavailable",
        "The LangChain backend could not be reached."
      );
    } finally {
      clearTimeout(timeout);
    }
  };
}

module.exports = {
  ConfigurationError,
  createChatHandler,
  readConfig,
  validateBody,
};
