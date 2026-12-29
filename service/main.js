// service/main.ts
import { createServer } from "node:http";
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message })
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/config.ts
import { chmodSync, mkdirSync, readFileSync as readFileSync2, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// service/proxy.ts
import { existsSync, readFileSync } from "node:fs";
import { Agent, request as httpsRequest } from "node:https";
var MAX_ANSWER = 8000000;
var TIMEOUT_MS = 18000;

class ForwardError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
var normalizeServer = (value) => {
  const trimmed = value?.trim();
  if (!trimmed)
    return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:")
      return "";
    if (url.username || url.password || url.search || url.hash)
      return "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
};
var isApiPath = (path) => path.startsWith("/rest/") && !path.includes("..") && !path.includes("//") && !path.includes("\\") && !/[\s]/.test(path);
var caBundle = () => {
  const candidates = [
    process.env.NODE_EXTRA_CA_CERTS,
    process.env.SSL_CERT_FILE,
    `${process.env.HOME ?? ""}/.config/opencode/certs/ca-bundle.crt`,
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/ssl/cert.pem"
  ];
  for (const path of candidates) {
    if (path && existsSync(path)) {
      try {
        return readFileSync(path, "utf8");
      } catch {}
    }
  }
  return;
};
var ca = caBundle();
var httpsAgent = ca ? new Agent({ ca }) : undefined;
var request = (url, method, headers, body) => new Promise((resolve, reject) => {
  let settled = false;
  const fail = (error) => {
    if (settled)
      return;
    settled = true;
    reject(error);
  };
  const req = httpsRequest(url, { method, headers, agent: httpsAgent, timeout: TIMEOUT_MS }, (response) => {
    const declared = Number(response.headers["content-length"] ?? "0");
    if (declared > MAX_ANSWER) {
      response.destroy();
      fail(new ForwardError("The answer is too large.", "RESPONSE_TOO_LARGE", 502));
      return;
    }
    const chunks = [];
    let size = 0;
    response.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_ANSWER) {
        response.destroy();
        fail(new ForwardError("The answer is too large.", "RESPONSE_TOO_LARGE", 502));
        return;
      }
      chunks.push(chunk);
    });
    response.on("end", () => {
      if (settled)
        return;
      settled = true;
      resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: response.headers });
    });
    response.on("error", () => fail(new ForwardError("The Bitbucket Data Center server could not be reached.", "UNREACHABLE", 502)));
  });
  req.on("timeout", () => {
    req.destroy();
    fail(new ForwardError("Bitbucket Data Center did not answer in time.", "TIMEOUT", 504));
  });
  req.on("error", () => fail(new ForwardError("The Bitbucket Data Center server could not be reached.", "UNREACHABLE", 502)));
  const timer = setTimeout(() => {
    req.destroy();
    fail(new ForwardError("Bitbucket Data Center did not answer in time.", "TIMEOUT", 504));
  }, TIMEOUT_MS);
  req.on("close", () => clearTimeout(timer));
  if (body !== undefined)
    req.write(body);
  req.end();
});
var forward = async (input) => {
  if (!isApiPath(input.path))
    throw new ForwardError("The path is not a Bitbucket REST path.", "BAD_PATH", 400);
  if (!["GET", "POST", "PUT", "DELETE"].includes(input.method))
    throw new ForwardError("The method is not allowed.", "BAD_METHOD", 400);
  const target = new URL(`${input.server}${input.path}`);
  if (target.origin !== new URL(input.server).origin)
    throw new ForwardError("The path leaves the server.", "BAD_PATH", 400);
  for (const [key, value] of Object.entries(input.query ?? {}))
    target.searchParams.set(key, String(value));
  const headers = {
    authorization: `Bearer ${input.token}`,
    accept: input.accept ?? "application/json"
  };
  if (input.body !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(input.body));
  }
  const answer = await request(target, input.method, headers, input.body);
  if (answer.status < 200 || answer.status >= 300) {
    return { status: answer.status, body: answer.body };
  }
  const login = answer.headers["x-ausername"];
  return {
    status: answer.status,
    body: answer.body,
    ...typeof login === "string" ? { headers: { "x-ausername": login } } : {}
  };
};

// service/config.ts
var dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() ?? "";
var configPath = dataDir ? join(dataDir, "settings.json") : "";
var readConfig = () => {
  if (!configPath)
    return null;
  try {
    const parsed = JSON.parse(readFileSync2(configPath, "utf8"));
    const server = normalizeServer(parsed.server);
    const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    if (!server || !token)
      return null;
    return {
      server,
      token,
      ...typeof parsed.account === "string" && parsed.account ? { account: parsed.account } : {}
    };
  } catch {
    return null;
  }
};
var publicConfig = (config) => config ? { server: config.server, hasToken: true, ...config.account ? { account: config.account } : {} } : { server: "", hasToken: false };
var saveConfig = (config) => {
  if (!configPath)
    throw new ForwardError("The service data folder is unavailable.", "NO_DATA_DIR", 500);
  mkdirSync(dataDir, { recursive: true, mode: 448 });
  const temporary = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(config), { mode: 384 });
  chmodSync(temporary, 384);
  renameSync(temporary, configPath);
  chmodSync(configPath, 384);
};
var probe = async (server, token) => {
  const properties = await forward({
    server,
    token,
    method: "GET",
    path: "/rest/api/1.0/application-properties",
    accept: "application/json"
  });
  const login = properties.headers?.["x-ausername"];
  if (!login)
    throw new ForwardError("The server did not identify the signed-in user. Check the HTTP access token.", "NO_USER", 401);
  try {
    const user = JSON.parse((await forward({ server, token, method: "GET", path: `/rest/api/1.0/users/${encodeURIComponent(login)}`, accept: "application/json" })).body);
    return user.displayName || login;
  } catch {
    return login;
  }
};

// service/images.ts
import { request as httpsRequest2 } from "node:https";
var MAX_IMAGE_BYTES = 2000000;
var IMAGE_TIMEOUT_MS = 1e4;
var MAX_REDIRECTS = 3;
var matchesServer = (target, server) => {
  try {
    const base = new URL(server);
    if (target.origin !== base.origin)
      return false;
    const prefix = base.pathname.replace(/\/+$/, "");
    return !prefix || target.pathname === prefix || target.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
};
var validateUrl = (raw, server) => {
  if (raw.length > 4096)
    throw new ForwardError("The image URL is too long.", "BAD_IMAGE_URL", 400);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ForwardError("The image URL is invalid.", "BAD_IMAGE_URL", 400);
  }
  if (url.username || url.password)
    throw new ForwardError("The image URL must not contain credentials.", "BAD_IMAGE_URL", 400);
  url.hash = "";
  if (!matchesServer(url, server)) {
    throw new ForwardError("Only images from the Bitbucket server can be loaded.", "BAD_IMAGE_URL", 400);
  }
  return url;
};
var requestBinary = (url, headers) => new Promise((resolve, reject) => {
  let settled = false;
  const fail = (error) => {
    if (settled)
      return;
    settled = true;
    reject(error);
  };
  const onResponse = (response) => {
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      response.resume();
      if (settled)
        return;
      settled = true;
      resolve({ status, headers: response.headers, body: Buffer.alloc(0) });
      return;
    }
    if (status < 200 || status >= 300) {
      response.resume();
      fail(new ForwardError(`The image host answered ${status}.`, "IMAGE_FAILED", 502));
      return;
    }
    const mime = String(response.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!mime.startsWith("image/")) {
      response.resume();
      fail(new ForwardError("The URL did not return an image.", "NOT_IMAGE", 415));
      return;
    }
    const declared = Number(response.headers["content-length"] ?? "0");
    if (declared > MAX_IMAGE_BYTES) {
      response.destroy();
      fail(new ForwardError("The image is too large.", "IMAGE_TOO_LARGE", 413));
      return;
    }
    const chunks = [];
    let size = 0;
    response.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) {
        response.destroy();
        fail(new ForwardError("The image is too large.", "IMAGE_TOO_LARGE", 413));
        return;
      }
      chunks.push(chunk);
    });
    response.on("end", () => {
      if (settled)
        return;
      settled = true;
      resolve({ status, headers: response.headers, body: Buffer.concat(chunks) });
    });
    response.on("error", () => fail(new ForwardError("The image could not be loaded.", "IMAGE_FAILED", 502)));
  };
  const req = httpsRequest2(url, {
    method: "GET",
    headers,
    timeout: IMAGE_TIMEOUT_MS,
    ...httpsAgent ? { agent: httpsAgent } : {}
  }, onResponse);
  req.on("timeout", () => {
    req.destroy();
    fail(new ForwardError("The image host did not answer in time.", "TIMEOUT", 504));
  });
  req.on("error", () => fail(new ForwardError("The image host could not be reached.", "UNREACHABLE", 502)));
  const timer = setTimeout(() => {
    req.destroy();
    fail(new ForwardError("The image host did not answer in time.", "TIMEOUT", 504));
  }, IMAGE_TIMEOUT_MS);
  req.on("close", () => clearTimeout(timer));
  req.end();
});
var fetchImage = async (input) => {
  let target = validateUrl(input.url, input.server);
  const seen = new Set;
  for (let redirects = 0;redirects <= MAX_REDIRECTS; redirects += 1) {
    if (seen.has(target.href))
      throw new ForwardError("The image URL redirects in a loop.", "IMAGE_FAILED", 502);
    seen.add(target.href);
    const headers = {
      accept: "image/*,*/*;q=0.8",
      "user-agent": "Mozilla/5.0 (compatible; OpenChamber Bitbucket DC)",
      authorization: `Bearer ${input.token}`
    };
    const answer = await requestBinary(target, headers);
    if (answer.status >= 300 && answer.status < 400) {
      const location = answer.headers.location;
      if (typeof location !== "string" || location.length === 0) {
        throw new ForwardError("The image URL redirected without a location.", "IMAGE_FAILED", 502);
      }
      let next;
      try {
        next = new URL(location, target);
      } catch {
        throw new ForwardError("The image URL redirected somewhere invalid.", "IMAGE_FAILED", 502);
      }
      target = validateUrl(next.href, input.server);
      continue;
    }
    if (answer.body.length === 0)
      throw new ForwardError("The image is empty.", "IMAGE_FAILED", 502);
    const mime = String(answer.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    return { dataUrl: `data:${mime};base64,${answer.body.toString("base64")}` };
  }
  throw new ForwardError("The image redirected too many times.", "IMAGE_FAILED", 502);
};

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? "");
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var host = createServiceHost({ env: process.env });
var MAX_BODY = 512 * 1024;
var answer = (response, status, body) => {
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text) });
  response.end(text);
};
var readBody = (request) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY) {
      reject(new ForwardError("The request is too large.", "BAD_REQUEST", 413));
      request.destroy();
      return;
    }
    chunks.push(chunk);
  });
  request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  request.on("error", reject);
});
var configured = () => {
  const config = readConfig();
  if (!config)
    throw new ForwardError("Set the server URL and HTTP access token in the Bitbucket DC panel.", "NOT_CONFIGURED", 409);
  return config;
};
var authorized = (request) => token !== "" && request.headers.authorization === `Bearer ${token}`;
var server = createServer(async (request, response) => {
  if (!authorized(request)) {
    answer(response, 401, { error: { code: "UNAUTHORIZED", message: "The service token is missing." } });
    return;
  }
  if (request.method === "GET" && request.url === "/health") {
    answer(response, 200, { ok: true });
    return;
  }
  if (request.method === "GET" && request.url === "/config") {
    answer(response, 200, publicConfig(readConfig()));
    return;
  }
  if (request.method === "PUT" && request.url === "/config") {
    try {
      const input = JSON.parse(await readBody(request));
      const current = readConfig();
      const server = normalizeServer(input.server);
      const accessToken = input.token?.trim() || current?.token || "";
      if (!server || !accessToken)
        throw new ForwardError("Enter the server URL and HTTP access token.", "NOT_CONFIGURED", 409);
      const account = await probe(server, accessToken);
      saveConfig({ server, token: accessToken, account });
      await host.emit("config-changed").catch(() => {});
      answer(response, 200, publicConfig(readConfig()));
    } catch (error) {
      if (error instanceof ForwardError) {
        answer(response, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof SyntaxError) {
        answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not JSON." } });
        return;
      }
      answer(response, 502, { error: { code: "UNREACHABLE", message: "The Bitbucket Data Center server could not be reached." } });
    }
    return;
  }
  if (request.method === "POST" && request.url === "/image") {
    try {
      const input = JSON.parse(await readBody(request));
      const settings = configured();
      const image = await fetchImage({ server: settings.server, token: settings.token, url: input.url ?? "" });
      answer(response, 200, image);
    } catch (error) {
      if (error instanceof ForwardError) {
        answer(response, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof SyntaxError) {
        answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not JSON." } });
        return;
      }
      answer(response, 502, { error: { code: "IMAGE_FAILED", message: "The image could not be loaded." } });
    }
    return;
  }
  if (request.method !== "POST" || request.url !== "/request") {
    answer(response, 404, { error: { code: "NOT_FOUND", message: "Only GET/PUT /config, POST /request and POST /image exist." } });
    return;
  }
  try {
    const payload = JSON.parse(await readBody(request));
    const settings = configured();
    if (normalizeServer(payload.origin) !== settings.server) {
      throw new ForwardError("The server URL changed; reopen the panel.", "SERVER_CHANGED", 409);
    }
    const result = await forward({
      server: settings.server,
      token: settings.token,
      method: payload.method ?? "GET",
      path: payload.path ?? "",
      query: payload.query,
      accept: payload.accept,
      body: payload.body
    });
    answer(response, 200, result);
  } catch (error) {
    if (error instanceof ForwardError) {
      answer(response, error.status, { error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof SyntaxError) {
      answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not JSON." } });
      return;
    }
    answer(response, 502, { error: { code: "UNREACHABLE", message: "The Bitbucket Data Center server could not be reached." } });
  }
});
if (!Number.isInteger(port) || port <= 0 || port > 65535 || token === "") {
  process.stderr.write(`The service needs OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN.
`);
  process.exit(1);
}
server.listen(port, "127.0.0.1");
var stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
