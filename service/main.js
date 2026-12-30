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
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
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
var MENTIONS_SEARCH_PATH = "/mentions/search";
var MENTIONS_RESOLVE_PATH = "/mentions/resolve";
var MENTIONS_SEARCH_TIMEOUT_MS = 2000;
var MENTIONS_RESOLVE_TIMEOUT_MS = 1e4;
var MENTIONS_IDLE_MS = 10 * 60000;
var MENTIONS_ITEMS_MAX = 20;
var MENTION_TITLE_MAX = 120;
var MENTION_ID_MAX = 256;
var MENTION_TEXT_MAX = 16000;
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
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== undefined)
          input.unset = update.unset;
        if (update?.replace !== undefined)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/waits.js
var WAITS_START_PATH = "/waits/start";
var WAITS_CHECK_PATH = "/waits/check";
var WAITS_STOP_PATH = "/waits/stop";
var WAITS_WIRE_VERSION = 1;
var WAIT_REQUEST_TIMEOUT_MS = 1e4;
var WAIT_SUMMARY_MAX = 2000;
var WAIT_LABEL_MAX = 80;
var WAIT_ERROR_MAX = 2000;
var parseBody = (body) => {
  try {
    const parsed = JSON.parse(body);
    return Object(parsed) === parsed && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
var argsOf = (wire) => {
  if (Object(wire) !== wire || wire === undefined || Array.isArray(wire))
    return null;
  const args = {};
  for (const [name, entry] of Object.entries(wire)) {
    if (String(entry) !== entry && !Number.isFinite(entry) && entry !== true && entry !== false)
      return null;
    args[name] = entry;
  }
  return args;
};
var readWaitStartRequest = (body) => {
  const wire = parseBody(body);
  if (!wire || wire.v !== WAITS_WIRE_VERSION)
    return null;
  const { requestId, wait } = wire;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (Object(wait) !== wait || wait === undefined)
    return null;
  const { id, type, session } = wait;
  if (String(id) !== id || id.length === 0 || String(type) !== type || type.length === 0)
    return null;
  const args = argsOf(wait.args);
  if (!args)
    return null;
  if (Object(session) !== session || session === undefined)
    return null;
  const sessionId = session.id;
  if (String(sessionId) !== sessionId || sessionId.length === 0)
    return null;
  const directory = session.directory;
  if (directory !== null && (String(directory) !== directory || directory.length === 0))
    return null;
  return { v: WAITS_WIRE_VERSION, requestId, wait: { id, type, args, session: { id: sessionId, directory } } };
};
var readWaitStopRequest = (body) => {
  const wire = parseBody(body);
  if (!wire || wire.v !== WAITS_WIRE_VERSION)
    return null;
  const { requestId, wait } = wire;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (Object(wait) !== wait || wait === undefined || wait.state === undefined)
    return null;
  const { id, type, state } = wait;
  if (String(id) !== id || id.length === 0 || String(type) !== type || type.length === 0)
    return null;
  const args = argsOf(wait.args);
  if (!args)
    return null;
  return { v: WAITS_WIRE_VERSION, requestId, wait: { id, type, args, state } };
};
var readWaitCheckRequest = (body) => {
  const wire = parseBody(body);
  if (!wire || wire.v !== WAITS_WIRE_VERSION)
    return null;
  const { requestId } = wire;
  if (String(requestId) !== requestId || requestId.length === 0 || !Array.isArray(wire.waits))
    return null;
  const waits = [];
  for (const entry of wire.waits) {
    if (Object(entry) !== entry || entry.state === undefined)
      return null;
    const { id, type, state } = entry;
    if (String(id) !== id || id.length === 0 || String(type) !== type || type.length === 0)
      return null;
    const args = argsOf(entry.args);
    if (!args)
      return null;
    waits.push({ id, type, args, state });
  }
  return { v: WAITS_WIRE_VERSION, requestId, waits };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/opencode-plugin.js
var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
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
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "knowledge",
  "workflow-runs",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "opencode-plugin-options",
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
  "generate-late",
  "microphone-audio",
  "microphone-ended"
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
var SOURCE_CONTROL_PROVIDER_WIRE_VERSION = 1;
var SOURCE_CONTROL_PROVIDER_METHODS = [
  "auth.verify",
  "auth.probe",
  "auth.status",
  "changeRequestStatus",
  "listChangeRequests",
  "changeRequestContext",
  "listIssues",
  "getIssue",
  "issueComments",
  "projectUpstream",
  "projectBranches",
  "listLabels",
  "listReviewerCandidates",
  "readChangeRequestPatch",
  "readChangeRequestFile",
  "liveSummaries",
  "readChangeRequestHead",
  "resolveChangeRequestSource",
  "reviewState",
  "mutation.resolveTarget",
  "mutation.perform",
  "mutation.reconcile"
];
var SOURCE_CONTROL_PROVIDER_STATUS_TIMEOUT_MS = 12000;
var SOURCE_CONTROL_PROVIDER_READ_TIMEOUT_MS = 20000;
var SOURCE_CONTROL_PROVIDER_MUTATION_TIMEOUT_MS = 30000;
var SOURCE_CONTROL_PROVIDER_AUTH_TIMEOUT_MS = 15000;
var SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX = 2000;
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var sourceControlProviderTimeoutMs = (method) => {
  if (method === "changeRequestStatus")
    return SOURCE_CONTROL_PROVIDER_STATUS_TIMEOUT_MS;
  if (method === "auth.verify" || method === "auth.probe" || method === "auth.status")
    return SOURCE_CONTROL_PROVIDER_AUTH_TIMEOUT_MS;
  if (method.startsWith("mutation."))
    return SOURCE_CONTROL_PROVIDER_MUTATION_TIMEOUT_MS;
  return SOURCE_CONTROL_PROVIDER_READ_TIMEOUT_MS;
};
var OPENCHAMBER_HOST_CALLBACK_URL = "OPENCHAMBER_HOST_CALLBACK_URL";
var SOURCE_CONTROL_OUTBOUND_PATH = "/source-control/outbound";
var SOURCE_CONTROL_OUTBOUND_TIMEOUT_MS = 20000;
var isSourceControlProviderMethod = (value) => SOURCE_CONTROL_PROVIDER_METHODS.some((method) => method === value);
var readSessionUser = (user) => {
  if (user === null)
    return null;
  if (Object(user) !== user || user === undefined)
    return;
  const { id, login } = user;
  const isPositiveSafeIntegerId = typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  const isBoundedStringId = typeof id === "string" && id.length > 0 && id.length <= 256;
  const validId = isPositiveSafeIntegerId || isBoundedStringId;
  if (!validId || String(login) !== login || login.length === 0)
    return;
  return { id, login };
};
var readSession = (session) => {
  if (session === null)
    return null;
  if (Object(session) !== session || session === undefined)
    return;
  const { instance, handle } = session;
  if (String(instance) !== instance || instance.length === 0 || String(handle) !== handle || handle.length === 0)
    return;
  const user = readSessionUser(session.user);
  if (user === undefined)
    return;
  return { instance, handle, user };
};
var readSourceControlProviderRequest = (body) => {
  let wire;
  try {
    const parsed = JSON.parse(body);
    if (Object(parsed) !== parsed || parsed === null)
      return null;
    wire = parsed;
  } catch {
    return null;
  }
  const { v, requestId, method, provider, input } = wire;
  if (v !== SOURCE_CONTROL_PROVIDER_WIRE_VERSION)
    return null;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (String(provider) !== provider || provider.length === 0)
    return null;
  if (String(method) !== method || !isSourceControlProviderMethod(method))
    return null;
  if (Object(input) !== input || Array.isArray(input))
    return null;
  const session = readSession(wire.session);
  if (session === undefined)
    return null;
  return { v: SOURCE_CONTROL_PROVIDER_WIRE_VERSION, requestId, method, provider, session, input };
};

class SourceControlForgeError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "SourceControlForgeError";
    this.code = code;
    this.status = status;
  }
}
var postOutbound = async (url, handle, request, timeoutMs, fail) => {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${handle}`, "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(timeoutMs + 5000)
    });
  } catch (error) {
    throw fail(`OpenChamber did not answer: ${error instanceof Error ? error.message : String(error)}`, "HOST_UNAVAILABLE", 0);
  }
  let answer;
  try {
    answer = Object(await response.json());
  } catch {
    throw fail("OpenChamber answered with something other than JSON", "HOST_UNAVAILABLE", response.status);
  }
  if (!response.ok) {
    const message = answer.error?.message;
    const code = answer.error?.code;
    throw fail(String(message) === message && message.length > 0 ? message : `OpenChamber refused the request (${response.status})`, String(code) === code && code.length > 0 ? code : "OUTBOUND_REFUSED", response.status);
  }
  if (!Number.isSafeInteger(answer.status) || String(answer.body) !== answer.body) {
    throw fail("OpenChamber relayed a malformed answer", "HOST_UNAVAILABLE", response.status);
  }
  const headers = {};
  for (const [name, text] of Object.entries(Object(answer.headers ?? {}))) {
    if (String(text) === text)
      headers[name] = text;
  }
  return { status: Number(answer.status), headers, body: answer.body };
};
var createSourceControlForge = ({ env }) => {
  const base = env[OPENCHAMBER_HOST_CALLBACK_URL];
  if (!base)
    throw new Error(`${OPENCHAMBER_HOST_CALLBACK_URL} is not set: only a service that provides "source-control" can reach a forge.`);
  const url = `${base.replace(/\/+$/, "")}${SOURCE_CONTROL_OUTBOUND_PATH}`;
  return {
    request: (handle, request) => postOutbound(url, handle, request, SOURCE_CONTROL_OUTBOUND_TIMEOUT_MS, (message, code, status) => new SourceControlForgeError(message, code, status))
  };
};
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/connection/config.ts
import { chmodSync, mkdirSync, readFileSync as readFileSync2, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// service/connection/proxy.ts
import { existsSync, readFileSync } from "node:fs";
import { Agent, request as httpsRequest } from "node:https";

// service/util/retry.ts
var RETRY_MAX_ATTEMPTS = 3;
var RETRY_BUDGET_MS = 1e4;
var RETRY_MIN_BUDGET_MS = 500;
var headerValue = (headers, name) => {
  if (!headers)
    return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name)
      continue;
    const raw = Array.isArray(value) ? value[0] : value;
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    return trimmed === "" ? null : trimmed;
  }
  return null;
};
var retryAfterMs = (headers) => {
  const value = headerValue(headers, "retry-after");
  if (value === null)
    return null;
  if (/^\d+$/.test(value))
    return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
};
var retryBudgetEnd = (deadline) => Math.min(Date.now() + RETRY_BUDGET_MS, deadline ?? Number.POSITIVE_INFINITY);
var shouldRetryRead = (method, status, attempt) => method === "GET" && (status === 429 || status === 503) && attempt < RETRY_MAX_ATTEMPTS;
var retryWaitMs = (headers, budgetEnd) => {
  const wait = retryAfterMs(headers);
  if (wait === null || Date.now() + wait + RETRY_MIN_BUDGET_MS > budgetEnd)
    return null;
  return wait;
};
var sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, Math.max(0, ms));
});

// service/util/timeout.ts
import { AsyncLocalStorage } from "node:async_hooks";

class OperationTimeoutError extends Error {
  constructor(message = "The operation did not answer in time.") {
    super(message);
    this.name = "OperationTimeoutError";
  }
}
var withTimeout = async (promise, timeoutMs, message) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new OperationTimeoutError(message)), Math.max(1, timeoutMs));
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined)
      clearTimeout(timer);
  }
};
var deadlines = new AsyncLocalStorage;
var withDeadline = (timeoutMs, work) => deadlines.run(Date.now() + Math.max(1, timeoutMs), work);
var currentDeadline = () => deadlines.getStore();
var remainingMs = (deadline = currentDeadline()) => {
  if (deadline === undefined)
    return;
  return Math.max(0, deadline - Date.now());
};
var timeoutWithin = (fallbackMs, deadline = currentDeadline()) => {
  const remaining = remainingMs(deadline);
  return remaining === undefined ? Math.max(1, fallbackMs) : Math.max(1, Math.min(fallbackMs, remaining));
};
var ensureDeadline = (deadline = currentDeadline(), message = "The operation did not answer in time.") => {
  const remaining = remainingMs(deadline);
  if (remaining !== undefined && remaining <= 0)
    throw new OperationTimeoutError(message);
};

// service/connection/proxy.ts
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
var isApiPath = (path) => {
  if (!path.startsWith("/rest/") || path.includes("//") || path.includes("\\") || /\s/.test(path))
    return false;
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  return !decoded.split("/").some((segment) => segment === "." || segment === "..");
};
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
var request = (url, method, headers, body, options) => {
  const deadline = options.deadline ?? currentDeadline();
  const baseTimeout = options.timeoutMs ?? TIMEOUT_MS;
  const remaining = remainingMs(deadline);
  if (remaining !== undefined && remaining <= 0) {
    return Promise.reject(new ForwardError("Bitbucket Data Center did not answer in time.", "TIMEOUT", 504));
  }
  const timeoutMs = Math.max(1, remaining === undefined ? baseTimeout : Math.min(baseTimeout, remaining));
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled)
        return;
      settled = true;
      reject(error);
    };
    const req = (options.request ?? httpsRequest)(url, { method, headers, agent: options.agent ?? httpsAgent, timeout: timeoutMs }, (response) => {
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
      response.on("aborted", () => fail(new ForwardError("The Bitbucket Data Center server could not be reached.", "UNREACHABLE", 502)));
      response.on("close", () => {
        if (!settled && response.complete === false) {
          fail(new ForwardError("The Bitbucket Data Center server could not be reached.", "UNREACHABLE", 502));
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      fail(new ForwardError("Bitbucket Data Center did not answer in time.", "TIMEOUT", 504));
    });
    req.on("error", () => fail(new ForwardError("The Bitbucket Data Center server could not be reached.", "UNREACHABLE", 502)));
    const timer = setTimeout(() => {
      req.destroy();
      fail(new ForwardError("Bitbucket Data Center did not answer in time.", "TIMEOUT", 504));
    }, timeoutMs);
    req.on("close", () => clearTimeout(timer));
    if (body !== undefined)
      req.write(body);
    req.end();
  });
};
var forward = async (input, options = {}) => {
  if (!isApiPath(input.path))
    throw new ForwardError("The path is not a Bitbucket REST path.", "BAD_PATH", 400);
  if (!["GET", "POST", "PUT", "DELETE"].includes(input.method))
    throw new ForwardError("The method is not allowed.", "BAD_METHOD", 400);
  let base;
  let target;
  try {
    base = new URL(input.server);
    target = new URL(`${input.server}${input.path}`);
  } catch {
    throw new ForwardError("The Bitbucket Data Center server URL is invalid.", "BAD_SERVER", 400);
  }
  if (target.origin !== base.origin)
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
  const deadline = options.deadline ?? currentDeadline();
  const forwardOptions = deadline === undefined ? options : { ...options, deadline };
  const budgetEnd = retryBudgetEnd(deadline);
  for (let attempt = 1;; attempt += 1) {
    const answer = await request(target, input.method, headers, input.body, forwardOptions);
    if (answer.status >= 200 && answer.status < 300) {
      const login = answer.headers["x-ausername"];
      return {
        status: answer.status,
        body: answer.body,
        ...typeof login === "string" ? { headers: { "x-ausername": login } } : {}
      };
    }
    const failure = { status: answer.status, body: answer.body };
    if (!shouldRetryRead(input.method, answer.status, attempt))
      return failure;
    const wait = retryWaitMs(answer.headers, budgetEnd);
    if (wait === null)
      return failure;
    await sleep(wait);
  }
};

// service/connection/current-user.ts
var readCurrentUser = async (forward, server, token) => {
  const properties = await forward({
    server,
    token,
    method: "GET",
    path: "/rest/api/1.0/application-properties",
    accept: "application/json"
  });
  const login = properties.headers?.["x-ausername"];
  if (!login)
    throw new ForwardError("Could not read the signed-in Bitbucket user. Check the HTTP access token.", "NO_USER", 401);
  let raw = null;
  try {
    const answer = await forward({
      server,
      token,
      method: "GET",
      path: `/rest/api/1.0/users/${encodeURIComponent(login)}`,
      accept: "application/json"
    });
    if (answer.status >= 200 && answer.status < 300) {
      const parsed = JSON.parse(answer.body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        raw = parsed;
    }
  } catch {}
  return { login, raw };
};

// service/connection/config.ts
var publicConfig = (config) => config ? { server: config.server, hasToken: true, ...config.account ? { account: config.account } : {} } : { server: "", hasToken: false };
var createConfigStore = ({ dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? "", forward: forward2 = forward } = {}) => {
  const directory = dataDir.trim();
  const configPath = directory ? join(directory, "settings.json") : "";
  const read = () => {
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
  const save = (config) => {
    if (!configPath)
      throw new ForwardError("The service data folder is unavailable.", "NO_DATA_DIR", 500);
    mkdirSync(directory, { recursive: true, mode: 448 });
    const temporary = `${configPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(config), { mode: 384 });
      chmodSync(temporary, 384);
      renameSync(temporary, configPath);
      chmodSync(configPath, 384);
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {}
      throw error;
    }
  };
  const probe = async (server, token) => {
    const { login, raw } = await readCurrentUser(forward2, server, token);
    return raw?.displayName || login;
  };
  return { read, publicView: () => publicConfig(read()), save, probe };
};

// service/source-control/drafts.ts
import { chmodSync as chmodSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync3, renameSync as renameSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as join2 } from "node:path";

// service/source-control/errors.ts
class CallError extends Error {
  status;
  code;
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// service/source-control/drafts.ts
var reviewDraftKey = (call, project, number) => {
  const login = call.session.user?.login;
  if (!login)
    throw new CallError("A review needs a signed-in account", 401);
  return [
    "review",
    call.identity.provider,
    call.session.instance,
    login.toLowerCase(),
    project.owner.toUpperCase(),
    project.name.toLowerCase(),
    String(number)
  ].join("|");
};
var isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var storedComment = (value) => {
  if (!isRecord(value))
    return null;
  const id = typeof value.id === "string" && value.id ? value.id : "";
  const path = typeof value.path === "string" && value.path ? value.path : "";
  const side = value.side === "old" || value.side === "new" ? value.side : null;
  const line = value.line === null || typeof value.line === "number" && Number.isSafeInteger(value.line) && value.line > 0 ? value.line : undefined;
  const startLine = value.startLine === null || typeof value.startLine === "number" && Number.isSafeInteger(value.startLine) && value.startLine > 0 ? value.startLine : undefined;
  const body = typeof value.body === "string" ? value.body : null;
  const author = value.author === null || typeof value.author === "string" ? value.author : undefined;
  if (!id || !path || !side || line === undefined || startLine === undefined || body === null || author === undefined)
    return null;
  return { id, path, side, line, startLine, body, author };
};
var storedDraft = (value) => {
  if (!isRecord(value) || !Array.isArray(value.comments))
    return null;
  const comments = value.comments.map(storedComment).filter((comment) => comment !== null);
  return {
    id: typeof value.id === "string" && value.id ? value.id : "draft",
    body: typeof value.body === "string" ? value.body : "",
    comments,
    headSha: typeof value.headSha === "string" ? value.headSha : "",
    updatedAt: typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : 0
  };
};
var createDraftStore = (dataDir) => {
  const directory = dataDir.trim();
  const file = directory ? join2(directory, "review-drafts.json") : "";
  const memory = new Map;
  const readAll = () => {
    if (!file)
      return Object.fromEntries(memory);
    try {
      const parsed = JSON.parse(readFileSync3(file, "utf8"));
      if (!isRecord(parsed))
        return {};
      return parsed;
    } catch {
      return {};
    }
  };
  const writeAll = (all) => {
    if (!file) {
      memory.clear();
      for (const [key, draft] of Object.entries(all)) {
        const stored = storedDraft(draft);
        if (stored)
          memory.set(key, stored);
      }
      return;
    }
    mkdirSync2(directory, { recursive: true, mode: 448 });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync2(temporary, JSON.stringify(all), { mode: 384 });
    chmodSync2(temporary, 384);
    renameSync2(temporary, file);
    chmodSync2(file, 384);
  };
  const draftOf = (all, key) => storedDraft(all[key]);
  const get = (key) => draftOf(readAll(), key);
  return {
    get,
    addComment: (key, input) => {
      const all = readAll();
      const draft = draftOf(all, key) ?? {
        id: `draft-${randomUUID()}`,
        body: "",
        comments: [],
        headSha: input.headSha,
        updatedAt: Date.now()
      };
      const comment = {
        id: `comment-${randomUUID()}`,
        path: input.path,
        side: input.side,
        line: input.line,
        startLine: input.startLine,
        body: input.body,
        author: input.author
      };
      draft.comments.push(comment);
      draft.headSha = input.headSha;
      draft.updatedAt = Date.now();
      all[key] = draft;
      writeAll(all);
      return comment;
    },
    updateComment: (key, commentId, body) => {
      const all = readAll();
      const draft = draftOf(all, key);
      const comment = draft?.comments.find((entry) => entry.id === commentId);
      if (!draft || !comment)
        return false;
      comment.body = body;
      draft.updatedAt = Date.now();
      all[key] = draft;
      writeAll(all);
      return true;
    },
    deleteComment: (key, commentId) => {
      const all = readAll();
      const draft = draftOf(all, key);
      if (!draft)
        return false;
      const index = draft.comments.findIndex((entry) => entry.id === commentId);
      if (index < 0)
        return false;
      draft.comments.splice(index, 1);
      if (draft.comments.length === 0)
        delete all[key];
      else {
        draft.updatedAt = Date.now();
        all[key] = draft;
      }
      writeAll(all);
      return true;
    },
    discard: (key) => {
      const all = readAll();
      if (!Object.hasOwn(all, key))
        return;
      delete all[key];
      writeAll(all);
    }
  };
};

// service/source-control/util.ts
var isRecord2 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var recordsOf = (value) => Array.isArray(value) ? value.filter(isRecord2) : [];
var recordOf = (value, what = "answer") => {
  if (!isRecord2(value))
    throw new CallError(`Bitbucket returned an invalid ${what}.`, 502, "BAD_RESPONSE");
  return value;
};
var pageOf = (value, what = "page") => {
  const page = recordOf(value, what);
  const rawValues = page.values;
  if (rawValues !== undefined && rawValues !== null && !Array.isArray(rawValues)) {
    throw new CallError(`Bitbucket returned an invalid ${what}.`, 502, "BAD_RESPONSE");
  }
  const values = Array.isArray(rawValues) ? rawValues.filter(isRecord2) : [];
  const next = typeof page.nextPageStart === "number" && Number.isSafeInteger(page.nextPageStart) && page.nextPageStart >= 0 ? page.nextPageStart : undefined;
  const hasNextField = Object.hasOwn(page, "nextPageStart");
  if (hasNextField && page.nextPageStart !== null && page.nextPageStart !== undefined && next === undefined) {
    throw new CallError(`Bitbucket returned an invalid ${what}.`, 502, "BAD_RESPONSE");
  }
  const isLastPage = page.isLastPage !== false || hasNextField && page.nextPageStart === null;
  return {
    values,
    isLastPage,
    ...next !== undefined ? { nextPageStart: next } : {}
  };
};
var text = (input, key) => {
  const value = input[key];
  return String(value) === value ? value : "";
};
var integer = (input, key) => {
  const value = input[key];
  return Number.isSafeInteger(value) ? Number(value) : 0;
};
var objectOf = (input, key) => {
  const value = input[key];
  return Object(value) === value && !Array.isArray(value) && value !== null ? Object(value) : {};
};
var selectorOf = (input, key) => {
  const value = input[key];
  if (Object(value) !== value || Array.isArray(value) || value === null)
    return;
  const object = Object(value);
  const owner = text(object, "owner");
  const name = text(object, "name") || text(object, "repo");
  return owner && name ? { owner, name } : undefined;
};
var normalizeOwner = (owner) => owner.startsWith("~") ? owner : owner.toUpperCase();
var isoTime = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};
var httpUrl = (value) => {
  if (!value)
    return;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : undefined;
  } catch {
    return;
  }
};
var userKeyOf = (user) => String(user.id ?? user.name ?? user.slug ?? "").toLowerCase();
var restPrefixFor = (module, owner, slug) => {
  const project = owner.startsWith("~") ? `/users/${encodeURIComponent(owner.slice(1))}` : `/projects/${encodeURIComponent(owner.toUpperCase())}`;
  return `/rest/${module}${project}/repos/${encodeURIComponent(slug)}`;
};
var restPrefix = (owner, slug) => restPrefixFor("api/1.0", owner, slug);
var gitRestPrefix = (owner, slug) => restPrefixFor("git/latest", owner, slug);
var webPath = (owner, slug) => {
  const project = owner.startsWith("~") ? `/users/${encodeURIComponent(owner.slice(1))}` : `/projects/${encodeURIComponent(owner.toUpperCase())}`;
  return `${project}/repos/${encodeURIComponent(slug)}`;
};

// service/source-control/client.ts
var forgeFailure = (response) => {
  let message = `Bitbucket answered ${response.status}`;
  try {
    const parsed = JSON.parse(response.body);
    if (isRecord2(parsed)) {
      const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
      const first = errors.find(isRecord2);
      if (first && typeof first.message === "string" && first.message.trim())
        message = first.message;
      else if (typeof parsed.message === "string" && parsed.message.trim())
        message = parsed.message;
    }
  } catch {}
  return new CallError(message, response.status);
};
var createApi = (call, forge, apiOptions = {}) => {
  const retryReads = apiOptions.retryReads !== false;
  const request = async (method, path, options = {}) => {
    const headers = { accept: options.accept ?? "application/json" };
    if (options.body)
      headers["content-type"] = "application/json";
    const budgetEnd = retryBudgetEnd(call.deadline);
    for (let attempt = 1;; attempt += 1) {
      ensureDeadline(call.deadline, "Bitbucket did not answer in time.");
      const response = await forge.request(call.session.handle, {
        method,
        path,
        query: options.query,
        headers,
        ...options.body ? { body: JSON.stringify(options.body) } : {}
      });
      if (response.status >= 200 && response.status < 300)
        return response;
      const failure = forgeFailure(response);
      if (!retryReads || !shouldRetryRead(method, response.status, attempt))
        throw failure;
      const wait = retryWaitMs(response.headers, budgetEnd);
      if (wait === null)
        throw failure;
      await sleep(wait);
    }
  };
  const json = async (method, path, options = {}) => {
    const response = await request(method, path, { ...options, accept: "application/json" });
    if (!response.body)
      return null;
    try {
      return JSON.parse(response.body);
    } catch {
      throw new CallError("Bitbucket returned an unreadable answer.", 502, "BAD_RESPONSE");
    }
  };
  const text = async (path, options = {}) => (await request("GET", path, { ...options, accept: "text/plain" })).body;
  return { request, json, text };
};

// src/shared/bitbucket-diff.ts
var normalizeBitbucketDiff = (diff) => diff.replace(/^diff --git src:\/\/(.+) dst:\/\/(.+)$/gm, "diff --git a/$1 b/$2").replace(/^--- src:\/\/(.+)$/gm, "--- a/$1").replace(/^\+\+\+ dst:\/\/(.+)$/gm, "+++ b/$1");
var decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
var stripPrefix = (value) => {
  let path = value.trim();
  if (path.startsWith('"') && path.endsWith('"'))
    path = path.slice(1, -1);
  path = path.replace(/^[ab]\//, "").replace(/^(src|dst):\/\//, "");
  return path === "/dev/null" ? "" : decode(path);
};
var headerPath = (header, side) => {
  const rest = header.replace(/^diff --git /, "");
  const match = /^(?:"?a\/|src:\/\/)(.+?) (?:"?b\/|dst:\/\/)(.+)$/.exec(rest);
  const value = side === "old" ? match?.[1] : match?.[2];
  return value === undefined ? undefined : decode(value);
};
var parseBitbucketDiff = (diff) => {
  const chunks = diff.split(/^(?=diff --git )/m).filter((chunk) => chunk.startsWith("diff --git "));
  const files = [];
  for (const patch of chunks) {
    const lines = patch.split(`
`);
    const header = lines[0] ?? "";
    const oldRaw = lines.find((line) => line.startsWith("--- "))?.slice(4).trim();
    const newRaw = lines.find((line) => line.startsWith("+++ "))?.slice(4).trim();
    const renameFrom = /^rename from (.+)$/m.exec(patch)?.[1];
    const renameTo = /^rename to (.+)$/m.exec(patch)?.[1];
    let oldPath = oldRaw ? stripPrefix(oldRaw) : renameFrom ? stripPrefix(renameFrom) : headerPath(header, "old") ?? "";
    let path = newRaw ? stripPrefix(newRaw) : renameTo ? stripPrefix(renameTo) : headerPath(header, "new") ?? "";
    if (renameTo)
      path = stripPrefix(renameTo);
    if (renameFrom)
      oldPath = stripPrefix(renameFrom);
    if (!path)
      path = oldPath;
    if (!oldPath)
      oldPath = path;
    if (!path)
      continue;
    const deleted = newRaw === "/dev/null" || /^deleted file mode/m.test(patch);
    const added = oldRaw === "/dev/null" || /^new file mode/m.test(patch);
    const renamed = Boolean(renameFrom || renameTo);
    const binary = /^Binary files .* differ$/m.test(patch) || /^GIT binary patch$/m.test(patch);
    const status = added ? "added" : deleted ? "deleted" : renamed ? "renamed" : binary ? "binary" : "modified";
    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (line.startsWith("+++") || line.startsWith("---"))
        continue;
      if (line.startsWith("+"))
        additions += 1;
      else if (line.startsWith("-"))
        deletions += 1;
    }
    files.push({ path, oldPath, status, additions, deletions, patch });
  }
  return files;
};

// service/source-control/diff.ts
var normalizeDiff = normalizeBitbucketDiff;
var diffLineTypes = (diff) => {
  const types = new Map;
  for (const { file } of splitDiff(normalizeDiff(diff)).values()) {
    let oldLine = 0;
    let newLine = 0;
    for (const row of (file.patch ?? "").split(`
`)) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        continue;
      }
      if (oldLine === 0 && newLine === 0 || row.startsWith("\\"))
        continue;
      if (row.startsWith("+")) {
        types.set(`${file.path}|new|${newLine}`, "ADDED");
        newLine += 1;
      } else if (row.startsWith("-")) {
        types.set(`${file.path}|old|${oldLine}`, "REMOVED");
        oldLine += 1;
      } else if (row.startsWith(" ")) {
        types.set(`${file.path}|new|${newLine}`, "CONTEXT");
        types.set(`${file.path}|old|${oldLine}`, "CONTEXT");
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  return types;
};
var splitDiff = (diff) => {
  const parts = new Map;
  for (const parsed of parseBitbucketDiff(diff)) {
    const status = parsed.status === "deleted" ? "removed" : parsed.status === "binary" ? "modified" : parsed.status;
    const file = {
      path: parsed.path,
      status,
      additions: parsed.additions,
      deletions: parsed.deletions,
      changes: parsed.additions + parsed.deletions,
      patch: parsed.patch
    };
    parts.set(file.path, { file, patch: parsed.patch });
  }
  return parts;
};

// service/source-control/mapping.ts
var compact = (project) => ({ id: project.id, owner: project.owner, name: project.name });
var IMAGE_SIZE_ATTRIBUTE = /(!\[[^\]]*\]\([^)\n]*\))\{(?=[^}\n]*(?:height|width)=\d+)[^}\n]*\}/g;
var normalizeBitbucketMarkdown = (value) => value.replace(IMAGE_SIZE_ATTRIBUTE, "$1");
var mapProject = (call, raw, remoteName, ownerHint) => {
  const repo = isRecord2(raw) ? raw : {};
  const project = isRecord2(repo.project) ? repo.project : undefined;
  const owner = normalizeOwner(typeof project?.key === "string" ? project.key : ownerHint ?? "");
  const name = typeof repo.slug === "string" ? repo.slug : "";
  const result = {
    ...call.identity,
    id: repo.id !== undefined ? String(repo.id) : "",
    owner,
    name,
    url: `${call.session.instance}${webPath(owner, name)}`,
    cloneUrl: `${call.session.instance}/scm/${encodeURIComponent(owner)}/${encodeURIComponent(name)}.git`
  };
  if (remoteName !== undefined)
    result.remoteName = remoteName;
  return result;
};
var mapUser = (call, raw) => {
  if (!isRecord2(raw))
    return null;
  const rawLogin = raw.name ?? raw.slug ?? raw.id;
  const login = typeof rawLogin === "string" ? rawLogin : rawLogin !== undefined ? String(rawLogin) : "";
  const display = typeof raw.displayName === "string" ? raw.displayName.trim() : "";
  const displayName = display || login;
  const user = {
    ...call.identity,
    id: login,
    username: displayName
  };
  if (display)
    user.name = display;
  if (typeof raw.emailAddress === "string" && raw.emailAddress)
    user.email = raw.emailAddress;
  return user;
};
var mapPull = (call, raw, project) => {
  const pull = isRecord2(raw) ? raw : {};
  const fromRef = isRecord2(pull.fromRef) ? pull.fromRef : undefined;
  const toRef = isRecord2(pull.toRef) ? pull.toRef : undefined;
  const state = pull.state === "OPEN" ? "open" : pull.state === "MERGED" ? "merged" : "closed";
  const createdAt = isoTime(pull.createdDate);
  const updatedAt = isoTime(pull.updatedDate);
  const id = typeof pull.id === "number" && Number.isFinite(pull.id) ? pull.id : 0;
  const title = typeof pull.title === "string" ? pull.title : "";
  const request = {
    ...call.identity,
    id: `${project.id}#${id}`,
    number: id,
    project,
    title,
    url: `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${id}`,
    state,
    draft: pull.draft === true,
    base: typeof toRef?.displayId === "string" ? toRef.displayId : "",
    head: typeof fromRef?.displayId === "string" ? fromRef.displayId : "",
    author: mapUser(call, isRecord2(pull.author) && isRecord2(pull.author.user) ? pull.author.user : undefined),
    labels: []
  };
  if (typeof pull.description === "string")
    request.body = normalizeBitbucketMarkdown(pull.description);
  if (typeof fromRef?.latestCommit === "string" && fromRef.latestCommit)
    request.headSha = fromRef.latestCommit;
  if (createdAt)
    request.createdAt = createdAt;
  if (updatedAt)
    request.updatedAt = updatedAt;
  return request;
};
var mapComment = (call, raw, pullUrl) => {
  if (!isRecord2(raw) || raw.id === undefined)
    return null;
  const comment = raw;
  const sessionLogin = call.session.user?.login ?? "";
  const authorRaw = comment.author?.name ?? comment.author?.slug ?? "";
  const authorLogin = typeof authorRaw === "string" ? authorRaw : "";
  const mine = Boolean(sessionLogin && authorLogin && sessionLogin === authorLogin);
  const mapped = {
    ...call.identity,
    id: String(comment.id),
    url: `${pullUrl}#comment-${comment.id}`,
    body: normalizeBitbucketMarkdown(typeof comment.text === "string" ? comment.text : ""),
    author: mapUser(call, isRecord2(comment.author) ? comment.author : undefined),
    canUpdate: mine,
    canDelete: mine
  };
  const createdAt = isoTime(comment.createdDate);
  const updatedAt = isoTime(comment.updatedDate);
  if (createdAt)
    mapped.createdAt = createdAt;
  if (updatedAt)
    mapped.updatedAt = updatedAt;
  return mapped;
};
var mapPullComments = (call, activities, pullUrl) => {
  const issueComments = [];
  const reviewComments = [];
  const seen = new Set;
  const push = (raw, inherited, inheritedThread) => {
    if (!isRecord2(raw))
      return;
    const comment = raw;
    if (comment.state === "DELETED")
      return;
    if (typeof comment.id === "number") {
      if (seen.has(comment.id))
        return;
      seen.add(comment.id);
    }
    const anchor = isRecord2(comment.anchor) && typeof comment.anchor.path === "string" && comment.anchor.path ? comment.anchor : inherited;
    const threadInfo = inheritedThread ?? (typeof comment.id === "number" ? { id: String(comment.id), resolved: comment.threadResolved === true || comment.state === "RESOLVED" } : undefined);
    const mapped = mapComment(call, comment, pullUrl);
    if (mapped) {
      const item = threadInfo ? {
        ...mapped,
        thread: {
          id: threadInfo.id,
          resolved: threadInfo.resolved,
          resolvable: true,
          first: inheritedThread === undefined,
          ...anchor?.path && anchor.orphaned ? { outdated: true } : {}
        }
      } : mapped;
      if (anchor?.path) {
        reviewComments.push({ ...item, path: anchor.path, line: typeof anchor.line === "number" ? anchor.line : null, position: null });
      } else {
        issueComments.push(item);
      }
    }
    for (const reply of recordsOf(comment.comments))
      push(reply, anchor, threadInfo);
  };
  for (const activity of recordsOf(activities)) {
    if (activity.action === "COMMENTED" && isRecord2(activity.comment))
      push(activity.comment);
  }
  return { issueComments, reviewComments };
};
var mapReviewThreads = (call, activities, pullUrl) => {
  const threads = [];
  let truncated = false;
  for (const activity of recordsOf(activities)) {
    if (activity.action !== "COMMENTED" || !isRecord2(activity.comment))
      continue;
    const root = activity.comment;
    if (root.state === "DELETED" || root.id === undefined || !isRecord2(root.anchor) || typeof root.anchor.path !== "string" || !root.anchor.path)
      continue;
    if (threads.length >= 1000) {
      truncated = true;
      break;
    }
    const comments = [];
    const visit = (raw) => {
      if (!isRecord2(raw))
        return;
      if (raw.state === "DELETED" || comments.length >= 1000) {
        if (raw.state !== "DELETED" && comments.length >= 1000)
          truncated = true;
        return;
      }
      const mapped = mapComment(call, raw, pullUrl);
      if (mapped) {
        const author = mapped.author?.username ? { login: mapped.author.username } : null;
        comments.push({
          id: mapped.id,
          body: mapped.body,
          createdAt: mapped.createdAt ?? "",
          url: mapped.url,
          author
        });
      }
      for (const reply of recordsOf(raw.comments))
        visit(reply);
    };
    visit(root);
    if (comments.length === 0)
      continue;
    const anchor = root.anchor;
    if (!isRecord2(anchor) || typeof anchor.path !== "string" || !anchor.path)
      continue;
    const side = anchor.fileType === "FROM" || anchor.lineType === "REMOVED" ? "old" : "new";
    const resolved = root.threadResolved === true || root.state === "RESOLVED";
    threads.push({
      id: String(root.id),
      path: anchor.path,
      side,
      line: typeof anchor.line === "number" ? anchor.line : null,
      startLine: null,
      resolved,
      ...anchor.orphaned ? { outdated: true } : {},
      canReply: true,
      canResolve: true,
      comments
    });
  }
  return { threads, truncated };
};
var mapCommits = (project, rawCommits) => recordsOf(rawCommits).flatMap((raw) => {
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!id)
    return [];
  const message = typeof raw.message === "string" ? raw.message : typeof raw.displayId === "string" ? raw.displayId : id;
  const headline = message.split(/\r?\n/)[0]?.trim() ?? "";
  return [
    {
      sha: id,
      headline,
      authorName: typeof raw.author?.displayName === "string" ? raw.author.displayName : typeof raw.author?.name === "string" ? raw.author.name : null,
      committedAt: isoTime(raw.authorTimestamp) ?? null,
      url: httpUrl(`${project.url}/commits/${encodeURIComponent(id)}`) ?? null
    }
  ];
});
var mapCI = (call, statuses, includeRuns) => {
  const list = recordsOf(statuses);
  if (list.length === 0)
    return null;
  const stateOf = (status) => (typeof status.state === "string" ? status.state : "").toUpperCase();
  let success = 0;
  let failure = 0;
  let pending = 0;
  let inProgress = 0;
  let startedAt;
  for (const status of list) {
    const value = stateOf(status);
    if (value === "SUCCESSFUL")
      success += 1;
    else if (value === "FAILED" || value === "ERROR" || value === "STOPPED" || value === "CANCELLED")
      failure += 1;
    else
      pending += 1;
    if (value === "INPROGRESS")
      inProgress += 1;
    const added = isoTime(status.dateAdded);
    if (added && (!startedAt || added < startedAt))
      startedAt = added;
  }
  const state = failure > 0 ? "failure" : pending > 0 ? "pending" : success === list.length ? "success" : "unknown";
  const summary = { state, total: list.length, success, failure, pending };
  if (inProgress > 0)
    summary.inProgress = inProgress;
  if (startedAt)
    summary.startedAt = startedAt;
  const ci = { summary };
  if (includeRuns) {
    ci.runs = list.map((status, index) => {
      const rawState = stateOf(status);
      const running = rawState === "INPROGRESS";
      const queued = rawState === "PENDING" || rawState === "QUEUED";
      const failed = rawState === "FAILED" || rawState === "ERROR";
      const cancelled = rawState === "STOPPED" || rawState === "CANCELLED";
      const added = isoTime(status.dateAdded);
      const conclusion = running || queued ? null : failed ? "failure" : cancelled ? "cancelled" : rawState === "SUCCESSFUL" ? "success" : "neutral";
      const key = typeof status.key === "string" && status.key.trim() ? status.key.trim() : "";
      const name = typeof status.name === "string" && status.name.trim() ? status.name.trim() : "";
      const run = {
        ...call.identity,
        id: `${key || name || "build"}-${index}`,
        name: name || key || "Bitbucket build",
        status: running ? "in_progress" : queued ? "queued" : "completed",
        conclusion
      };
      if (added) {
        run.startedAt = added;
        if (!running && !queued)
          run.completedAt = added;
      }
      const detailsUrl = httpUrl(typeof status.url === "string" ? status.url : undefined);
      if (detailsUrl)
        run.detailsUrl = detailsUrl;
      const description = typeof status.description === "string" ? status.description.trim() : "";
      if (description)
        run.output = { summary: description };
      return run;
    });
  }
  return ci;
};
var reviewStateOf = (status, role) => {
  const value = (typeof status === "string" ? status : "").toUpperCase();
  if (value === "APPROVED")
    return "approved";
  if (value === "NEEDS_WORK")
    return "changes_requested";
  if (value === "UNAPPROVED")
    return role === "PARTICIPANT" ? null : "pending";
  return role === "REVIEWER" ? "pending" : null;
};
var mapReviewData = (call, raw, activities, pullUrl) => {
  const pull = isRecord2(raw) ? raw : {};
  const activityList = recordsOf(activities);
  const author = mapUser(call, isRecord2(pull.author) && isRecord2(pull.author.user) ? pull.author.user : undefined);
  const authorKey = author?.id ?? "";
  const commented = new Set;
  for (const activity of activityList) {
    if (activity.action !== "COMMENTED")
      continue;
    const commentAuthor = mapUser(call, isRecord2(activity.comment) && isRecord2(activity.comment.author) ? activity.comment.author : isRecord2(activity.user) ? activity.user : undefined);
    if (commentAuthor?.id)
      commented.add(commentAuthor.id);
  }
  const reviewers = [];
  const reviewerSeen = new Set;
  const states = new Map;
  const addState = (user, state) => {
    const key = user.id || user.username;
    if (!key || states.has(key))
      return;
    states.set(key, { user, state });
  };
  for (const entry of recordsOf(pull.reviewers)) {
    const user = mapUser(call, isRecord2(entry.user) ? entry.user : undefined);
    if (!user || !user.id || !user.username)
      continue;
    if (!reviewerSeen.has(user.id)) {
      reviewerSeen.add(user.id);
      reviewers.push(user);
    }
    addState(user, reviewStateOf(entry.status, entry.role ?? "REVIEWER") ?? "pending");
  }
  for (const entry of recordsOf(pull.participants)) {
    const user = mapUser(call, isRecord2(entry.user) ? entry.user : undefined);
    if (!user || !user.id || !user.username || user.id === authorKey)
      continue;
    const explicit = reviewStateOf(entry.status, entry.role ?? "PARTICIPANT");
    const state = explicit ?? (commented.has(user.id) ? "commented" : null);
    if (state)
      addState(user, state);
  }
  const reviews = [];
  const verdicts = [];
  const reviewActivityAuthors = new Set;
  for (const activity of activityList) {
    if (activity.action !== "APPROVED" && activity.action !== "NEEDS_WORK")
      continue;
    const reviewer = mapUser(call, isRecord2(activity.user) ? activity.user : undefined);
    if (!reviewer || !reviewer.username)
      continue;
    const state = activity.action === "APPROVED" ? "approved" : "changes_requested";
    const submittedAt = isoTime(activity.createdDate) ?? null;
    reviews.push({
      id: `review-${activity.id ?? `${reviewer.id}-${state}`}`,
      state,
      author: { login: reviewer.username },
      submittedAt
    });
    reviewActivityAuthors.add(reviewer.username);
    verdicts.push({
      state,
      author: reviewer,
      createdAt: submittedAt,
      url: `${pullUrl}#activity-${activity.id ?? ""}`
    });
  }
  for (const entry of states.values()) {
    if (entry.state !== "approved" && entry.state !== "changes_requested" || reviewActivityAuthors.has(entry.user.username))
      continue;
    reviews.push({
      id: `review-${entry.user.id}-${entry.state}`,
      state: entry.state,
      author: { login: entry.user.username },
      submittedAt: null
    });
  }
  reviews.sort((left, right) => (right.submittedAt ?? "").localeCompare(left.submittedAt ?? ""));
  return { reviewers, reviewerStates: [...states.values()], reviews, verdicts };
};

// service/source-control/repository.ts
import { execFile } from "node:child_process";

// src/shared/bitbucket-url.ts
var dcHost = (origin) => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return "";
  }
};
var dcOwner = (owner) => owner.startsWith("~") ? owner : owner.toUpperCase();
var decode2 = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
var cleanSlug = (slug) => decode2(slug).replace(/\.git$/i, "");
var repoFromParts = (host, rawParts, dcOrigin) => {
  let parts = rawParts;
  if (dcOrigin && host === dcHost(dcOrigin)) {
    try {
      const base = new URL(dcOrigin).pathname.split("/").filter(Boolean);
      if (base.length > 0 && base.every((segment, index) => parts[index] === segment))
        parts = parts.slice(base.length);
    } catch {}
  }
  if (parts[0]?.toLowerCase() === "scm")
    parts = parts.slice(1);
  if (!dcOrigin || host !== dcHost(dcOrigin) || parts.length !== 2)
    return null;
  const [owner, slug] = parts;
  if (!owner || !slug)
    return null;
  return { owner: dcOwner(owner), slug: cleanSlug(slug) };
};
var repoFromUrl = (value, dcOrigin) => {
  try {
    const url = new URL(value.trim());
    return repoFromParts(url.hostname.toLowerCase(), url.pathname.split("/").filter(Boolean), dcOrigin);
  } catch {
    return null;
  }
};
var parseBitbucketRemote = (url, dcOrigin) => {
  if (!dcOrigin)
    return null;
  const text = url.trim();
  if (!text)
    return null;
  if (/^[a-z+]+:\/\//i.test(text))
    return repoFromUrl(text, dcOrigin);
  const match = /^(?:[^@/\s]+@)?([^/:\s]+):(.+)$/.exec(text);
  if (!match?.[1] || !match[2])
    return null;
  return repoFromParts(match[1].toLowerCase(), match[2].replace(/\\/g, "/").split("/").filter(Boolean), dcOrigin);
};
var parseBitbucketRepoInput = (value, dcOrigin) => {
  if (!dcOrigin)
    return null;
  const text = value.trim();
  if (!text)
    return null;
  if (/^[a-z+]+:\/\//i.test(text))
    return repoFromUrl(text, dcOrigin);
  if (/^[^/\s]+@[^/:\s]+:/.test(text))
    return parseBitbucketRemote(text, dcOrigin);
  const parts = text.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length >= 3 && /[.:]/.test(parts[0])) {
    const rest = parts.slice(1);
    if (rest[0]?.toLowerCase() === "scm")
      rest.shift();
    return repoFromParts(parts[0].replace(/:\d+$/, "").toLowerCase(), rest, dcOrigin);
  }
  if (parts.length !== 2)
    return null;
  const [owner, slug] = parts;
  if (!owner || !slug)
    return null;
  return { owner: dcOwner(owner), slug: cleanSlug(slug) };
};

// service/source-control/repository.ts
var gitRemoteUrl = (directory, remote) => new Promise((resolve, reject) => {
  execFile("git", ["-C", directory, "remote", "get-url", "--", remote], { timeout: timeoutWithin(5000), env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout) => {
    if (error)
      reject(new CallError(`The remote "${remote}" could not be read`, 404, "REMOTE_NOT_FOUND"));
    else
      resolve(stdout.trim());
  });
});
var repoPathOf = (project) => restPrefix(project.owner, project.name);
var resolveRepo = async (ctx, directory, remote, selector) => {
  let owner;
  let name;
  if (selector) {
    owner = normalizeOwner(selector.owner);
    name = selector.name;
  } else {
    const parsed = parseBitbucketRemote(await ctx.remoteUrl(directory, remote), ctx.call.session.instance);
    if (!parsed)
      throw new CallError(`The remote "${remote}" is not a repository on ${ctx.call.session.instance}`, 404, "REMOTE_NOT_ON_INSTANCE");
    owner = parsed.owner;
    name = parsed.slug;
  }
  const value = await ctx.api.json("GET", restPrefix(owner, name));
  const raw = recordOf(value, "repository answer");
  if (typeof raw.slug !== "string" || !raw.slug)
    throw new CallError("Bitbucket returned an incomplete repository.", 502, "BAD_RESPONSE");
  const remoteName = selector ? undefined : remote;
  return { raw, project: mapProject(ctx.call, raw, remoteName, owner) };
};
var readPull = async (ctx, project, number) => {
  const value = await ctx.api.json("GET", `${repoPathOf(project)}/pull-requests/${number}`);
  const raw = recordOf(value, "pull request answer");
  if (typeof raw.id !== "number" || !Number.isFinite(raw.id)) {
    throw new CallError("Bitbucket returned an incomplete pull request.", 502, "BAD_RESPONSE");
  }
  if (!isRecord2(raw.fromRef) || !isRecord2(raw.toRef)) {
    throw new CallError("Bitbucket returned an incomplete pull request.", 502, "BAD_RESPONSE");
  }
  return raw;
};
var readDefaultBranchSafe = async (ctx, project) => {
  try {
    const branch = await ctx.api.json("GET", `${repoPathOf(project)}/branches/default`);
    return isRecord2(branch) && typeof branch.displayId === "string" && branch.displayId ? branch.displayId : undefined;
  } catch (error) {
    if (error instanceof CallError && error.status === 401)
      throw error;
    return;
  }
};
var readMergeCheckSafe = async (ctx, project, number) => {
  try {
    const value = await ctx.api.json("GET", `${repoPathOf(project)}/pull-requests/${number}/merge`);
    if (!isRecord2(value))
      return { mergeable: null, mergeableState: null };
    const answer = value;
    if (typeof answer.canMerge !== "boolean")
      return { mergeable: null, mergeableState: null };
    const conflicted = answer.conflicted === true || answer.outcome === "CONFLICTED";
    const mergeable = answer.canMerge && !conflicted;
    const outcome = typeof answer.outcome === "string" ? answer.outcome.trim() : "";
    const mergeableState = mergeable ? "clean" : conflicted ? "dirty" : outcome && outcome.toUpperCase() !== "CLEAN" ? outcome.toLowerCase() : "blocked";
    return { mergeable, mergeableState };
  } catch (error) {
    if (error instanceof CallError && error.status === 401)
      throw error;
    return { mergeable: null, mergeableState: null };
  }
};
var pullQuery = (state) => {
  switch (state) {
    case "merged":
      return "MERGED";
    case "closed":
      return "DECLINED";
    case "all":
      return "ALL";
    default:
      return "OPEN";
  }
};
var findBranchPull = async (ctx, project, branch) => {
  const base = `${repoPathOf(project)}/pull-requests`;
  const open = pageOf(await ctx.api.json("GET", base, {
    query: { at: `refs/heads/${branch}`, direction: "OUTGOING", state: "OPEN", limit: "1" }
  }), "pull request page");
  const openFind = open.values.find((pull) => typeof pull.id === "number" && Number.isFinite(pull.id));
  if (openFind)
    return openFind;
  const recent = pageOf(await ctx.api.json("GET", base, {
    query: { at: `refs/heads/${branch}`, direction: "OUTGOING", state: "ALL", limit: "1", order: "NEWEST" }
  }), "pull request page");
  const recentFind = recent.values.find((pull) => typeof pull.id === "number" && Number.isFinite(pull.id));
  return recentFind ?? null;
};
var ACTIVITY_PAGE_LIMIT = 100;
var ACTIVITY_PAGE_MAX = 3;
var readActivities = async (ctx, project, number) => {
  const path = `${repoPathOf(project)}/pull-requests/${number}/activities`;
  const activities = [];
  let start;
  for (let pageIndex = 0;pageIndex < ACTIVITY_PAGE_MAX; pageIndex += 1) {
    const page = pageOf(await ctx.api.json("GET", path, {
      query: { limit: String(ACTIVITY_PAGE_LIMIT), ...start === undefined ? {} : { start: String(start) } }
    }), "activity page");
    activities.push(...page.values);
    if (page.isLastPage || page.nextPageStart === undefined)
      break;
    start = page.nextPageStart;
  }
  return activities;
};
var COMMIT_PAGE_LIMIT = 100;
var COMMIT_PAGE_MAX = 3;
var readCommits = async (ctx, project, number) => {
  const path = `${repoPathOf(project)}/pull-requests/${number}/commits`;
  const values = [];
  let start;
  let hasMore = false;
  for (let pageIndex = 0;pageIndex < COMMIT_PAGE_MAX; pageIndex += 1) {
    const page = pageOf(await ctx.api.json("GET", path, {
      query: { limit: String(COMMIT_PAGE_LIMIT), ...start === undefined ? {} : { start: String(start) } }
    }), "commit page");
    values.push(...page.values);
    hasMore = !page.isLastPage && page.nextPageStart !== undefined;
    if (!hasMore)
      break;
    start = page.nextPageStart;
  }
  return { values, complete: !hasMore };
};
var readBuildStatusesSafe = async (ctx, sha) => {
  const path = `/rest/build-status/1.0/commits/${encodeURIComponent(sha)}`;
  const statuses = [];
  try {
    let start;
    for (let pageIndex = 0;pageIndex < 2; pageIndex += 1) {
      const page = pageOf(await ctx.api.json("GET", path, {
        query: { limit: "100", ...start === undefined ? {} : { start: String(start) } }
      }), "build status page");
      statuses.push(...page.values);
      if (page.isLastPage || page.nextPageStart === undefined)
        break;
      start = page.nextPageStart;
    }
    return statuses;
  } catch (error) {
    if (error instanceof CallError && error.status === 401)
      throw error;
    return [];
  }
};
var remoteFile = async (ctx, project, path, at) => {
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".."))
    throw new CallError(`"${path}" is not a file path`, 400);
  return ctx.api.text(`${repoPathOf(project)}/raw/${segments.map(encodeURIComponent).join("/")}`, { query: { at } });
};

// service/source-control/mutation-support.ts
var TARGET_KEYS = ["number", "head", "base", "headSha"];
var OUTCOME_UNKNOWN = { state: "outcome-unknown" };
var NOT_APPLIED = {
  state: "failed",
  result: { failureStatus: 409, failureCode: "SOURCE_CONTROL_MUTATION_NOT_APPLIED" }
};
var MERGE_STRATEGIES = {
  merge: ["no-ff", "ff", "ff-only"],
  squash: ["squash", "squash-ff-only"],
  rebase: ["rebase-no-ff", "rebase-ff-only"]
};
var mergeStrategyId = (settings, method) => {
  const order = MERGE_STRATEGIES[method];
  if (!order)
    throw new CallError("merge method must be merge, squash or rebase", 400);
  const mergeConfig = isRecord2(settings) && isRecord2(settings.mergeConfig) ? settings.mergeConfig : {};
  const enabled = new Set;
  for (const entry of recordsOf(mergeConfig.strategies)) {
    if (typeof entry.id === "string" && entry.id && entry.enabled !== false)
      enabled.add(entry.id);
  }
  const fallback = isRecord2(mergeConfig.defaultStrategy) ? mergeConfig.defaultStrategy : null;
  if (fallback && typeof fallback.id === "string" && fallback.id && fallback.enabled !== false)
    enabled.add(fallback.id);
  if (enabled.size === 0)
    return order[0];
  const chosen = order.find((id) => enabled.has(id));
  if (!chosen)
    throw new CallError(`The repository does not enable the "${method}" merge method`, 422);
  return chosen;
};
var mergeStrategyFor = async (ctx, project, method) => {
  if (!MERGE_STRATEGIES[method])
    throw new CallError("merge method must be merge, squash or rebase", 400);
  const settings = await ctx.api.json("GET", `${repoPathOf(project)}/settings/pull-requests`);
  return mergeStrategyId(isRecord2(settings) ? settings : {}, method);
};
var providerTargetJson = (target) => {
  const value = { owner: target.owner, name: target.name };
  if (target.number !== undefined)
    value.number = target.number;
  if (target.headOwner)
    value.headOwner = target.headOwner;
  if (target.headName)
    value.headName = target.headName;
  return value;
};
var resolutionJson = (providerTarget, target) => ({
  providerTarget: providerTargetJson(providerTarget),
  target
});
var mutationTarget = (context, project, fields) => {
  const target = {
    repositoryId: text(context, "repositoryId"),
    bindingRevision: integer(context, "bindingRevision"),
    primaryRemote: text(context, "primaryRemote"),
    project: compact(project)
  };
  for (const key of TARGET_KEYS) {
    const value = fields[key];
    if (value === undefined)
      continue;
    if (key === "number")
      target.number = Number(value);
    else
      target[key] = String(value);
  }
  return target;
};
var readResolved = (input) => {
  const resolved = objectOf(input, "resolved");
  const raw = objectOf(resolved, "providerTarget");
  const providerTarget = { owner: text(raw, "owner"), name: text(raw, "name") };
  const number = integer(raw, "number");
  if (number)
    providerTarget.number = number;
  const headOwner = text(raw, "headOwner");
  if (headOwner)
    providerTarget.headOwner = headOwner;
  const headName = text(raw, "headName");
  if (headName)
    providerTarget.headName = headName;
  return { providerTarget, target: objectOf(resolved, "target") };
};
var pullPath = (project, number) => `${repoPathOf(project)}/pull-requests/${number}`;
var repoRef = (owner, name) => owner.startsWith("~") ? { slug: name } : { slug: name, project: { key: owner.toUpperCase() } };
var reviewerNames = (pull) => recordsOf(pull.reviewers).flatMap((entry) => {
  const login = entry.user?.name ?? entry.user?.slug;
  return typeof login === "string" && login ? [login] : [];
});
var reviewStatusOf = (pull, login) => {
  const matches = (entry) => {
    const user = entry.user;
    return Boolean(user && (user.name === login || user.slug === login));
  };
  const entries = [...recordsOf(pull.reviewers), ...recordsOf(pull.participants)];
  const entry = entries.find(matches);
  return typeof entry?.status === "string" ? entry.status.toUpperCase() : "";
};
var visitComments = (activities, visit) => {
  const walk = (comment) => {
    if (!comment || typeof comment !== "object")
      return false;
    if (visit(comment) === true)
      return true;
    for (const reply of recordsOf(comment.comments))
      if (walk(reply))
        return true;
    return false;
  };
  for (const activity of recordsOf(activities)) {
    if (activity.action === "COMMENTED" && activity.comment && walk(activity.comment))
      return true;
  }
  return false;
};
var hasComment = (activities, login, body) => {
  let found = false;
  visitComments(activities, (comment) => {
    if ((comment.author?.name ?? comment.author?.slug) === login && (comment.text ?? "") === body) {
      found = true;
      return true;
    }
    return false;
  });
  return found;
};
var findPullComment = async (ctx, project, number, commentId) => {
  const activities = await readActivities(ctx, project, number);
  let match = null;
  visitComments(activities, (comment) => {
    if (String(comment.id ?? "") !== commentId)
      return false;
    match = comment;
    return true;
  });
  return match;
};
var resolveMutationTarget = async (ctx, input) => {
  const context = objectOf(input, "context");
  const expected = objectOf(context, "target");
  const kind = text(input, "kind");
  const replayOf = objectOf(input, "replayOf");
  const primaryRemote = text(context, "primaryRemote");
  const expectedProject = objectOf(expected, "project");
  const selector = text(expectedProject, "owner") && text(expectedProject, "name") ? { owner: text(expectedProject, "owner"), name: text(expectedProject, "name") } : undefined;
  const { raw, project } = await resolveRepo(ctx, text(context, "directory"), primaryRemote, selector);
  const baseTarget = { owner: project.owner, name: project.name };
  if (kind === "change-request-create") {
    const normalized = objectOf(input, "input");
    const remote = text(normalized, "remote");
    if (remote && remote !== primaryRemote) {
      throw new CallError(`Pull requests open on the bound remote "${primaryRemote}", not "${remote}"`, 409, "SOURCE_CONTROL_MUTATION_REMOTE_MISMATCH");
    }
    const headRemote = text(normalized, "headRemote");
    if (headRemote && headRemote !== primaryRemote) {
      const head = await resolveRepo(ctx, text(context, "directory"), headRemote);
      if (head.raw.id !== raw.id) {
        baseTarget.headOwner = head.project.owner;
        baseTarget.headName = head.project.name;
      }
    }
    return resolutionJson(baseTarget, mutationTarget(context, project, { head: text(expected, "head"), base: text(expected, "base") }));
  }
  if (kind.startsWith("issue-"))
    throw new CallError("Bitbucket issues are not supported by this provider.", 501, "UNSUPPORTED");
  const replayTarget = objectOf(replayOf, "target");
  const number = integer(replayTarget, "number") || integer(expected, "number");
  if (!number)
    throw new CallError("target number is required", 400, "INVALID_SOURCE_CONTROL_MUTATION_CONTEXT");
  if (Object.keys(replayTarget).length > 0)
    return resolutionJson({ ...baseTarget, number }, replayTarget);
  const pull = await readPull(ctx, project, number);
  for (const [key, actual] of [
    ["head", pull.fromRef.displayId],
    ["base", pull.toRef.displayId],
    ["headSha", pull.fromRef.latestCommit ?? ""]
  ]) {
    const wanted = text(expected, key);
    if (wanted && wanted !== actual) {
      throw new CallError(`The pull request ${key} changed`, 409, "SOURCE_CONTROL_MUTATION_TARGET_MISMATCH");
    }
  }
  const fields = {
    number,
    head: pull.fromRef.displayId,
    base: pull.toRef.displayId
  };
  if (pull.fromRef.latestCommit)
    fields.headSha = pull.fromRef.latestCommit;
  return resolutionJson({ ...baseTarget, number }, mutationTarget(context, project, fields));
};

// service/source-control/mutations.ts
var createMutationHandlers = ({ forge, remoteUrl = gitRemoteUrl, drafts }) => {
  const ctxOf = (call) => ({ call, api: createApi(call, forge), remoteUrl });
  const unsupported = async () => {
    throw new CallError("This Bitbucket provider does not support this operation.", 501, "UNSUPPORTED");
  };
  const perform = async (ctx, input) => {
    const kind = text(input, "kind");
    const normalized = objectOf(input, "input");
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    const path = providerTarget.number ? pullPath(providerTarget, number) : repoPathOf(providerTarget);
    switch (kind) {
      case "change-request-create": {
        const head = text(target, "head");
        const base = text(target, "base");
        if (!head || !base)
          throw new CallError("head and base are required", 400, "INVALID_SOURCE_CONTROL_MUTATION_CONTEXT");
        const body = {
          title: text(normalized, "title"),
          fromRef: { id: `refs/heads/${head}`, repository: repoRef(providerTarget.headOwner ?? providerTarget.owner, providerTarget.headName ?? providerTarget.name) },
          toRef: { id: `refs/heads/${base}`, repository: repoRef(providerTarget.owner, providerTarget.name) }
        };
        if (Object.hasOwn(normalized, "body"))
          body.description = text(normalized, "body");
        if (normalized.draft === true)
          body.draft = true;
        const created = await ctx.api.json("POST", `${repoPathOf(providerTarget)}/pull-requests`, { body });
        if (!created?.id)
          throw new CallError("Bitbucket did not return the created pull request", 502);
        return { number: created.id };
      }
      case "change-request-update": {
        const pull = await readPull(ctx, providerTarget, number);
        const body = {
          version: pull.version ?? 0,
          title: text(normalized, "title"),
          description: Object.hasOwn(normalized, "body") ? text(normalized, "body") : pull.description ?? "",
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } }))
        };
        await ctx.api.json("PUT", path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }
      case "change-request-base": {
        const base = text(normalized, "base").replace(/^refs\/heads\//, "");
        if (!base)
          throw new CallError("base is required", 400, "INVALID_SOURCE_CONTROL_MUTATION_CONTEXT");
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can change their target branch", 409);
        const body = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? "",
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
          toRef: { id: `refs/heads/${base}` }
        };
        await ctx.api.json("PUT", path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }
      case "change-request-comment": {
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json("POST", `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, "body") }
        });
        return {};
      }
      case "change-request-comment-update": {
        const commentId = text(normalized, "commentId");
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment)
          throw new CallError("The comment is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        const version = comment.version ?? 0;
        await ctx.api.json("PUT", `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(version) },
          body: { text: text(normalized, "body"), version }
        });
        return {};
      }
      case "change-request-comment-delete": {
        const commentId = text(normalized, "commentId");
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment)
          throw new CallError("The comment is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        await ctx.api.request("DELETE", `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(comment.version ?? 0) }
        });
        return {};
      }
      case "change-request-thread-reply": {
        const threadId = text(normalized, "threadId");
        const parentId = Number(threadId);
        if (!Number.isSafeInteger(parentId) || parentId <= 0) {
          throw new CallError("The thread is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        }
        const parent = await findPullComment(ctx, providerTarget, number, threadId);
        if (!parent)
          throw new CallError("The thread is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json("POST", `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, "body"), parent: { id: parentId } }
        });
        return {};
      }
      case "change-request-thread-resolve": {
        const threadId = text(normalized, "threadId");
        const comment = await findPullComment(ctx, providerTarget, number, threadId);
        if (!comment)
          throw new CallError("The thread is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        const version = comment.version ?? 0;
        await ctx.api.json("PUT", `${path}/comments/${encodeURIComponent(threadId)}`, {
          query: { version: String(version) },
          body: { version, threadResolved: normalized.resolved === true }
        });
        return {};
      }
      case "change-request-review-comment": {
        const login = ctx.call.session.user?.login;
        if (!login)
          throw new CallError("A review needs a signed-in account", 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can be reviewed", 409);
        const position = objectOf(normalized, "position");
        const pathValue = text(position, "path");
        const line = integer(position, "line") || null;
        if (!pathValue || line === null)
          throw new CallError("Line comments need a path and line", 422);
        drafts.addComment(reviewDraftKey(ctx.call, providerTarget, number), {
          path: pathValue,
          side: text(position, "side") === "old" ? "old" : "new",
          line,
          startLine: integer(position, "startLine") || null,
          body: text(normalized, "body"),
          author: login,
          headSha: (pull.fromRef.latestCommit ?? "").toLowerCase()
        });
        return {};
      }
      case "change-request-review-comment-update": {
        const commentId = text(normalized, "commentId");
        const key = reviewDraftKey(ctx.call, providerTarget, number);
        if (!drafts.updateComment(key, commentId, text(normalized, "body"))) {
          throw new CallError("The draft comment is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        }
        return {};
      }
      case "change-request-review-comment-delete": {
        const commentId = text(normalized, "commentId");
        const key = reviewDraftKey(ctx.call, providerTarget, number);
        if (!drafts.deleteComment(key, commentId)) {
          throw new CallError("The draft comment is not on this pull request", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        }
        return {};
      }
      case "change-request-review-discard":
        drafts.discard(reviewDraftKey(ctx.call, providerTarget, number));
        return {};
      case "change-request-review-dismiss": {
        const login = ctx.call.session.user?.login;
        if (!login)
          throw new CallError("A review needs a signed-in account", 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can be reviewed", 409);
        await ctx.api.json("PUT", `${path}/participants/${encodeURIComponent(login)}`, {
          query: { version: String(pull.version ?? 0) },
          body: { status: "UNAPPROVED" }
        });
        return {};
      }
      case "change-request-review": {
        const verdict = text(normalized, "verdict");
        if (verdict !== "approve" && verdict !== "request-changes" && verdict !== "comment") {
          throw new CallError("Bitbucket reviews take approve, request-changes or comment verdicts", 400);
        }
        const login = ctx.call.session.user?.login;
        if (!login)
          throw new CallError("A review needs a signed-in account", 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can be reviewed", 409);
        const wantedHead = text(target, "headSha");
        if (wantedHead && pull.fromRef.latestCommit && pull.fromRef.latestCommit !== wantedHead) {
          throw new CallError("The pull request head changed", 409, "SOURCE_CONTROL_MUTATION_TARGET_MISMATCH");
        }
        if (verdict !== "comment") {
          const status = verdict === "approve" ? "APPROVED" : "NEEDS_WORK";
          await ctx.api.json("PUT", `${path}/participants/${encodeURIComponent(login)}`, {
            query: { version: String(pull.version ?? 0) },
            body: { status }
          });
        }
        const draftKey = reviewDraftKey(ctx.call, providerTarget, number);
        const draft = drafts.get(draftKey);
        if (draft) {
          if (draft.comments.length > 0) {
            const needsDiff = draft.comments.some((comment) => comment.line !== null);
            const lineTypes = needsDiff ? diffLineTypes(await ctx.api.text(`${path}/diff`)) : new Map;
            for (const draftComment of draft.comments) {
              const current = await readPull(ctx, providerTarget, number);
              const commentBody = { text: draftComment.body };
              if (draftComment.line !== null) {
                const lineType = lineTypes.get(`${draftComment.path}|${draftComment.side}|${draftComment.line}`) ?? (draftComment.side === "old" ? "REMOVED" : "ADDED");
                commentBody.anchor = {
                  path: draftComment.path,
                  line: draftComment.line,
                  lineType,
                  fileType: draftComment.side === "old" ? "FROM" : "TO"
                };
              }
              await ctx.api.json("POST", `${path}/comments`, {
                query: { version: String(current.version ?? 0) },
                body: commentBody
              });
              drafts.deleteComment(draftKey, draftComment.id);
            }
          } else {
            drafts.discard(draftKey);
          }
        }
        let commented = false;
        const bodyText = text(normalized, "body");
        if (bodyText) {
          const updated = await readPull(ctx, providerTarget, number);
          await ctx.api.json("POST", `${path}/comments`, {
            query: { version: String(updated.version ?? 0) },
            body: { text: bodyText }
          });
          commented = true;
        }
        return { commented };
      }
      case "change-request-state": {
        const state = text(normalized, "state");
        const pull = await readPull(ctx, providerTarget, number);
        if (state === "closed") {
          if (pull.state === "OPEN") {
            await ctx.api.json("POST", `${path}/decline`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== "DECLINED") {
            throw new CallError("Only open pull requests can be declined", 409);
          }
          return { state: "closed" };
        }
        if (state === "open") {
          if (pull.state === "DECLINED") {
            await ctx.api.json("POST", `${path}/reopen`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== "OPEN") {
            throw new CallError("Only declined pull requests can be reopened", 409);
          }
          return { state: "open" };
        }
        throw new CallError("state must be open or closed", 400);
      }
      case "change-request-reviewers": {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean) : [];
        const pull = await readPull(ctx, providerTarget, number);
        const body = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? "",
          reviewers: names.map((name) => ({ user: { name } }))
        };
        await ctx.api.json("PUT", path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }
      case "change-request-merge": {
        const method = text(normalized, "method");
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can be merged", 409);
        const strategyId = await mergeStrategyFor(ctx, providerTarget, method);
        const response = await ctx.api.request("POST", `${path}/merge`, {
          query: { version: String(pull.version ?? 0) },
          body: { version: pull.version ?? 0, strategyId }
        });
        if (response.status === 202)
          return { merged: false, outcome: "queued" };
        const after = await readPull(ctx, providerTarget, number);
        return { merged: after.state === "MERGED" };
      }
      case "change-request-ready":
      case "change-request-draft": {
        const draft = kind === "change-request-draft";
        const pull = await readPull(ctx, providerTarget, number);
        const body = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? "",
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
          draft
        };
        await ctx.api.json("PUT", path, { query: { version: String(pull.version ?? 0) }, body });
        return draft ? { draft: true } : { ready: true };
      }
      case "change-request-rebase": {
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== "OPEN")
          throw new CallError("Only open pull requests can be rebased", 409);
        const wantedHead = text(target, "headSha");
        if (wantedHead && pull.fromRef.latestCommit && pull.fromRef.latestCommit !== wantedHead) {
          throw new CallError("The pull request head changed", 409, "SOURCE_CONTROL_MUTATION_TARGET_MISMATCH");
        }
        await ctx.api.json("POST", `${gitRestPrefix(providerTarget.owner, providerTarget.name)}/pull-requests/${number}/rebase`, {
          body: { version: pull.version ?? 0 }
        });
        return {};
      }
      default:
        throw new CallError(`${kind} is not a write this Bitbucket provider offers`, 501, "UNSUPPORTED");
    }
  };
  const reconcile = async (ctx, input) => {
    const kind = text(input, "kind");
    const normalized = objectOf(input, "input");
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    switch (kind) {
      case "change-request-create": {
        const head = text(target, "head");
        const base = text(target, "base");
        const page = pageOf(await ctx.api.json("GET", `${repoPathOf(providerTarget)}/pull-requests`, {
          query: { state: "OPEN", at: `refs/heads/${head}`, direction: "OUTGOING", limit: "20" }
        }), "pull request page");
        const match = page.values.find((pull) => pull.fromRef?.displayId === head && pull.toRef?.displayId === base);
        return match && typeof match.id === "number" ? { state: "succeeded", result: { number: match.id } } : OUTCOME_UNKNOWN;
      }
      case "change-request-update": {
        const pull = await readPull(ctx, providerTarget, number);
        const titleMatches = pull.title === text(normalized, "title");
        const bodyMatches = !Object.hasOwn(normalized, "body") || (pull.description ?? "") === text(normalized, "body");
        return titleMatches && bodyMatches ? { state: "succeeded", result: {} } : OUTCOME_UNKNOWN;
      }
      case "change-request-base": {
        const pull = await readPull(ctx, providerTarget, number);
        const base = text(normalized, "base").replace(/^refs\/heads\//, "");
        return pull.toRef.displayId === base ? { state: "succeeded", result: {} } : NOT_APPLIED;
      }
      case "change-request-review-dismiss": {
        const login = ctx.call.session.user?.login;
        if (!login)
          return OUTCOME_UNKNOWN;
        const pull = await readPull(ctx, providerTarget, number);
        const status = reviewStatusOf(pull, login);
        return status === "APPROVED" || status === "NEEDS_WORK" ? NOT_APPLIED : { state: "succeeded", result: {} };
      }
      case "change-request-comment-update": {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, "commentId"));
        return comment && (comment.text ?? "") === text(normalized, "body") ? { state: "succeeded", result: {} } : OUTCOME_UNKNOWN;
      }
      case "change-request-comment-delete": {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, "commentId"));
        return comment ? NOT_APPLIED : { state: "succeeded", result: {} };
      }
      case "change-request-thread-resolve": {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, "threadId"));
        const resolved = comment?.threadResolved === true || comment?.state === "RESOLVED";
        return comment && resolved === (normalized.resolved === true) ? { state: "succeeded", result: {} } : NOT_APPLIED;
      }
      case "change-request-review": {
        const login = ctx.call.session.user?.login;
        if (!login)
          return OUTCOME_UNKNOWN;
        const pull = await readPull(ctx, providerTarget, number);
        const verdict = text(normalized, "verdict");
        if (verdict === "approve" || verdict === "request-changes") {
          const wanted = verdict === "approve" ? "APPROVED" : "NEEDS_WORK";
          if (reviewStatusOf(pull, login) !== wanted)
            return NOT_APPLIED;
        }
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        if (draft && draft.comments.length > 0)
          return NOT_APPLIED;
        const bodyText = text(normalized, "body");
        const commented = bodyText ? hasComment(await readActivities(ctx, providerTarget, number), login, bodyText) : false;
        if (bodyText && !commented)
          return NOT_APPLIED;
        return { state: "succeeded", result: { commented } };
      }
      case "change-request-review-comment": {
        const position = objectOf(normalized, "position");
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        const line = integer(position, "line") || null;
        const landed = draft?.comments.some((comment) => comment.path === text(position, "path") && comment.side === (text(position, "side") === "old" ? "old" : "new") && comment.line === line && comment.body === text(normalized, "body"));
        return landed ? { state: "succeeded", result: {} } : OUTCOME_UNKNOWN;
      }
      case "change-request-review-comment-update": {
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        const comment = draft?.comments.find((entry) => entry.id === text(normalized, "commentId"));
        return comment && comment.body === text(normalized, "body") ? { state: "succeeded", result: {} } : NOT_APPLIED;
      }
      case "change-request-review-comment-delete": {
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        return draft?.comments.some((entry) => entry.id === text(normalized, "commentId")) ? NOT_APPLIED : { state: "succeeded", result: {} };
      }
      case "change-request-review-discard":
        return drafts.get(reviewDraftKey(ctx.call, providerTarget, number)) ? NOT_APPLIED : { state: "succeeded", result: {} };
      case "change-request-state": {
        const pull = await readPull(ctx, providerTarget, number);
        const wanted = text(normalized, "state");
        const actual = pull.state === "OPEN" ? "open" : pull.state === "DECLINED" ? "closed" : "merged";
        return actual === wanted ? { state: "succeeded", result: { state: wanted } } : NOT_APPLIED;
      }
      case "change-request-reviewers": {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean).sort() : [];
        const pull = await readPull(ctx, providerTarget, number);
        const actual = reviewerNames(pull).sort();
        return actual.length === names.length && actual.every((name, index) => name === names[index]) ? { state: "succeeded", result: {} } : NOT_APPLIED;
      }
      case "change-request-merge": {
        const pull = await readPull(ctx, providerTarget, number);
        return pull.state === "MERGED" ? { state: "succeeded", result: { merged: true } } : NOT_APPLIED;
      }
      case "change-request-ready":
      case "change-request-draft": {
        const pull = await readPull(ctx, providerTarget, number);
        const wantsDraft = kind === "change-request-draft";
        if (pull.draft === wantsDraft) {
          return { state: "succeeded", result: wantsDraft ? { draft: true } : { ready: true } };
        }
        return NOT_APPLIED;
      }
      default:
        return OUTCOME_UNKNOWN;
    }
  };
  return {
    "mutation.resolveTarget": async (call, input) => resolveMutationTarget(ctxOf(call), input),
    "mutation.perform": async (call, input) => await perform(ctxOf(call), input),
    "mutation.reconcile": async (call, input) => await reconcile(ctxOf(call), input),
    resolveChangeRequestSource: unsupported
  };
};

// src/shared/jira-links.ts
var ISSUE_KEY = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]+-\d+)(?![A-Za-z0-9_])/g;
var URL_PATTERN = /https?:\/\/[^\s<>()\[\]{}"'`]+/g;
var BROWSE_PATH = /^(.*\/browse\/)([A-Za-z][A-Za-z0-9_]+-\d+)\/?$/i;
var PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,63}$/;
var IGNORED_PROJECTS = new Set([
  "ASCII",
  "CSS",
  "CSV",
  "ECMA",
  "ES",
  "GIF",
  "HTML",
  "HTTP",
  "HTTPS",
  "IEEE",
  "ISO",
  "JDK",
  "JPG",
  "JSON",
  "JVM",
  "MD",
  "PDF",
  "PNG",
  "RFC",
  "SHA",
  "SQL",
  "SVG",
  "TLS",
  "TOML",
  "URI",
  "URL",
  "UTF",
  "UUID",
  "XML",
  "YAML"
]);
var normalizeJiraBaseUrl = (value) => {
  if (typeof value !== "string")
    return "";
  const trimmed = value.trim();
  if (trimmed === "")
    return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return "";
    if (url.username || url.password || url.search || url.hash)
      return "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
};
var parseJiraProjectKeys = (value) => {
  const parts = Array.isArray(value) ? value.map((entry) => String(entry)) : typeof value === "string" ? value.split(/[\s,]+/) : [];
  const keys = new Set;
  for (const part of parts) {
    const key = part.trim().toUpperCase();
    if (PROJECT_KEY.test(key))
      keys.add(key);
  }
  return [...keys];
};
var jiraOptionsFromSettings = (settings) => ({
  baseUrl: settings?.["jira-url"] ?? "",
  projectKeys: settings?.["jira-projects"] ?? ""
});
var browseLink = (raw, allowed) => {
  const cleaned = raw.replace(/[.,;:!?*_~]+$/, "");
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  const match = BROWSE_PATH.exec(parsed.pathname);
  if (!match?.[1] || !match[2])
    return null;
  const key = match[2].toUpperCase();
  if (allowed && !allowed.has(key.slice(0, key.lastIndexOf("-"))))
    return null;
  return {
    key,
    url: `${parsed.origin}${match[1]}${key}`
  };
};
var jiraLinksFor = (sources, options = {}) => {
  const baseUrl = normalizeJiraBaseUrl(options.baseUrl);
  const projectKeys = parseJiraProjectKeys(options.projectKeys);
  const allowed = projectKeys.length > 0 ? new Set(projectKeys) : null;
  const links = new Map;
  const texts = sources.filter((source) => typeof source === "string" && source.trim() !== "");
  for (const text of texts) {
    for (const match of text.matchAll(URL_PATTERN)) {
      const link = browseLink(match[0], allowed);
      if (link && !links.has(link.key))
        links.set(link.key, link.url);
    }
  }
  if (baseUrl) {
    for (const text of texts) {
      const withoutUrls = text.replace(URL_PATTERN, " ");
      for (const match of withoutUrls.matchAll(ISSUE_KEY)) {
        const key = match[1];
        if (!key)
          continue;
        const project = key.slice(0, key.lastIndexOf("-"));
        if (allowed) {
          if (!allowed.has(project))
            continue;
        } else if (IGNORED_PROJECTS.has(project)) {
          continue;
        }
        if (!links.has(key))
          links.set(key, `${baseUrl}/browse/${key}`);
      }
    }
  }
  return [...links].map(([key, url]) => ({ key, url }));
};
var jiraReferencesFor = (links) => links.flatMap((link) => {
  const dash = link.key.lastIndexOf("-");
  const number = Number(link.key.slice(dash + 1));
  if (dash < 0 || !Number.isSafeInteger(number) || number <= 0)
    return [];
  return [{
    kind: "issue",
    number,
    url: link.url,
    createdAt: null,
    title: link.key,
    repo: link.key.slice(0, dash)
  }];
});

// service/source-control/identity.ts
var PULL_STATES = ["OPEN", "MERGED", "DECLINED"];
var intersectDcUsers = (left, right) => {
  const result = new Map;
  for (const [key, user] of left)
    if (right.has(key))
      result.set(key, user);
  return result;
};
var ignoreMissing = (error) => {
  if (error instanceof CallError && error.status === 401)
    throw error;
  return null;
};
var dashboardPage = async (ctx, role, state, limit) => pageOf(await ctx.api.json("GET", "/rest/api/1.0/dashboard/pull-requests", {
  query: { role, state, limit }
}), "dashboard page");
var authoredUser = async (ctx) => {
  const open = await dashboardPage(ctx, "AUTHOR", "OPEN", "1");
  const first = open.values?.[0]?.author?.user;
  if (first && userKeyOf(first))
    return first;
  const closed = await Promise.all(PULL_STATES.slice(1).map((state) => dashboardPage(ctx, "AUTHOR", state, "1").catch(ignoreMissing)));
  for (const page of closed) {
    const author = page?.values?.[0]?.author?.user;
    if (author && userKeyOf(author))
      return author;
  }
  return null;
};
var roleCandidates = async (ctx, role, field) => {
  const pages = await Promise.all(PULL_STATES.map((state) => dashboardPage(ctx, role, state, "50").catch(ignoreMissing)));
  let candidates = null;
  for (const page of pages) {
    for (const pull of page?.values ?? []) {
      const entries = recordsOf(pull[field]);
      const users = entries.map((entry) => entry.user).filter((user) => Boolean(user && userKeyOf(user)));
      if (users.length === 0)
        continue;
      const set = new Map(users.map((user) => [userKeyOf(user), user]));
      candidates = candidates ? intersectDcUsers(candidates, set) : set;
      if (candidates.size === 0)
        return null;
    }
  }
  return candidates && candidates.size > 0 ? candidates : null;
};
var findCurrentUser = async (ctx) => {
  const author = await authoredUser(ctx);
  if (author)
    return author;
  const [reviewer, participant] = await Promise.all([
    roleCandidates(ctx, "REVIEWER", "reviewers").catch(ignoreMissing),
    roleCandidates(ctx, "PARTICIPANT", "participants").catch(ignoreMissing)
  ]);
  const combined = reviewer && participant ? intersectDcUsers(reviewer, participant) : null;
  const match = combined?.size === 1 ? combined : reviewer?.size === 1 ? reviewer : participant?.size === 1 ? participant : combined ?? reviewer ?? participant;
  if (match?.size === 1)
    return [...match.values()][0];
  const names = match ? [...match.values()].map((user) => user.name ?? user.displayName ?? String(user.id ?? "")).filter(Boolean).slice(0, 5).join(", ") : "";
  throw new CallError(`Could not determine the signed-in Bitbucket user: Bitbucket reports it in X-AUSERNAME, which the provider proxy does not relay, and this account has no authored, reviewed or participated pull request${names ? `; reviewer and participant activity matched several users (${names})` : ""}.`, 502, "NO_USER");
};

// service/source-control/reads.ts
var PAGE_SIZE = 20;
var SCAN_PAGE_SIZE = 100;
var SCAN_TTL_MS = 2 * 60000;
var SCAN_CACHE_MAX = 16;
var SCAN_PAGES_MAX = 1000;
var createReadHandlers = ({ forge, remoteUrl = gitRemoteUrl, drafts, readSettings }) => {
  const ctxOf = (call) => ({ call, api: createApi(call, forge), remoteUrl });
  const filteredScans = new Map;
  const pruneScans = (now) => {
    for (const [key, scan] of filteredScans) {
      if (scan.expiresAt <= now)
        filteredScans.delete(key);
    }
    while (filteredScans.size >= SCAN_CACHE_MAX) {
      const oldest = filteredScans.keys().next().value;
      if (oldest === undefined)
        break;
      filteredScans.delete(oldest);
    }
  };
  const labelsUnsupported = async () => {
    throw new CallError("Bitbucket Data Center has no pull request labels.", 501, "UNSUPPORTED");
  };
  return {
    "auth.verify": async (call) => {
      const user = await findCurrentUser(ctxOf(call));
      const forgeUser = {
        id: Number(user.id ?? 0),
        login: user.name ?? user.slug ?? String(user.id ?? "")
      };
      if (user.displayName)
        forgeUser.name = user.displayName;
      if (user.emailAddress)
        forgeUser.email = user.emailAddress;
      return { user: forgeUser };
    },
    "auth.probe": async (call) => {
      const ctx = ctxOf(call);
      try {
        const value = await ctx.api.json("GET", "/rest/api/1.0/application-properties");
        const properties = recordOf(value, "application-properties answer");
        if (typeof properties.version === "string" || properties.displayName === "Bitbucket") {
          return { supported: true, ...typeof properties.version === "string" && properties.version ? { version: properties.version } : {} };
        }
        return { supported: false, message: "This server does not identify as Bitbucket Data Center." };
      } catch (error) {
        if (error instanceof CallError && (error.status === 401 || error.status === 403)) {
          return { supported: true, message: "The server requires a token." };
        }
        if (error instanceof CallError && error.status === 404)
          return { supported: false, message: "This server does not expose the Bitbucket REST API." };
        throw error;
      }
    },
    changeRequestStatus: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"));
      const branch = text(input, "branch");
      const found = await findBranchPull(ctx, project, branch);
      const [defaultBranch, statuses, merge] = await Promise.all([
        project.defaultBranch ? Promise.resolve(project.defaultBranch) : readDefaultBranchSafe(ctx, project),
        found?.fromRef.latestCommit ? readBuildStatusesSafe(ctx, found.fromRef.latestCommit) : Promise.resolve([]),
        found?.state === "OPEN" ? readMergeCheckSafe(ctx, project, found.id) : Promise.resolve({ mergeable: null, mergeableState: null })
      ]);
      const projectWithBranch = defaultBranch ? { ...project, defaultBranch } : project;
      const changeRequest = found ? mapPull(call, found, projectWithBranch) : null;
      if (changeRequest && merge.mergeable !== null) {
        changeRequest.mergeable = merge.mergeable;
        changeRequest.mergeableState = merge.mergeableState;
      }
      const ci = mapCI(call, statuses, false);
      return {
        identity: call.identity,
        project: projectWithBranch,
        branch,
        changeRequest,
        ci,
        ...changeRequest?.state === "open" && merge.mergeable !== null ? { canMerge: merge.mergeable } : {},
        resolvedRemoteName: text(input, "remote") || null,
        defaultBranch: defaultBranch ?? null
      };
    },
    listChangeRequests: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"));
      const page = Math.max(1, integer(input, "page") || 1);
      const state = text(input, "state") || "open";
      const stateQuery = pullQuery(state);
      const query = text(input, "query").trim().toLowerCase();
      const people = text(input, "people") || "any";
      const login = call.session.user?.login?.toLowerCase() ?? "";
      const rawLogin = (user) => {
        const value = user?.name ?? user?.slug ?? "";
        return typeof value === "string" ? value.toLowerCase() : "";
      };
      const matches = (pull) => {
        if (query && !(typeof pull.title === "string" ? pull.title : "").toLowerCase().includes(query))
          return false;
        if (people === "any")
          return true;
        if (!login)
          return false;
        if (people === "created")
          return rawLogin(pull.author?.user) === login;
        const reviewers = recordsOf(pull.reviewers).some((entry) => rawLogin(entry.user) === login);
        if (people === "reviewRequested")
          return reviewers;
        if (people === "assigned")
          return reviewers || recordsOf(pull.participants).some((entry) => rawLogin(entry.user) === login);
        return true;
      };
      const listPath = `${repoPathOf(project)}/pull-requests`;
      if (!query && people === "any") {
        const start = (page - 1) * PAGE_SIZE;
        const response = pageOf(await ctx.api.json("GET", listPath, {
          query: { state: stateQuery, limit: String(PAGE_SIZE), start: String(start), order: "NEWEST" }
        }), "pull request page");
        const pulls = response.values.filter((pull) => typeof pull.id === "number" && Number.isFinite(pull.id));
        return { items: pulls.map((pull) => mapPull(call, pull, project)), page, hasMore: !response.isLastPage };
      }
      const scanKey = JSON.stringify([
        call.session.instance,
        String(call.session.user?.id ?? ""),
        login,
        project.owner,
        project.name,
        stateQuery,
        query,
        people
      ]);
      const now = Date.now();
      if (page === 1)
        filteredScans.delete(scanKey);
      let scan = page > 1 ? filteredScans.get(scanKey) : undefined;
      if (scan && scan.expiresAt <= now) {
        filteredScans.delete(scanKey);
        scan = undefined;
      }
      if (!scan) {
        pruneScans(now);
        scan = {
          matches: [],
          seen: new Set,
          nextStart: 0,
          exhausted: false,
          expiresAt: now + SCAN_TTL_MS
        };
        filteredScans.set(scanKey, scan);
      } else {
        scan.expiresAt = now + SCAN_TTL_MS;
        filteredScans.delete(scanKey);
        filteredScans.set(scanKey, scan);
      }
      const offset = (page - 1) * PAGE_SIZE;
      const wanted = offset + PAGE_SIZE;
      let fetchedPages = 0;
      while (!scan.exhausted && scan.matches.length < wanted) {
        if (fetchedPages >= SCAN_PAGES_MAX) {
          throw new CallError("Bitbucket returned too many pull request pages to scan.", 502, "BAD_RESPONSE");
        }
        fetchedPages += 1;
        const start = scan.nextStart;
        const response = pageOf(await ctx.api.json("GET", listPath, {
          query: { state: stateQuery, limit: String(SCAN_PAGE_SIZE), start: String(start), order: "NEWEST" }
        }), "pull request page");
        for (const pull of response.values) {
          if (typeof pull.id !== "number" || !Number.isFinite(pull.id) || scan.seen.has(pull.id))
            continue;
          scan.seen.add(pull.id);
          if (matches(pull))
            scan.matches.push(pull);
        }
        const next = response.isLastPage ? undefined : response.nextPageStart;
        if (next === undefined || next <= start)
          scan.exhausted = true;
        else
          scan.nextStart = next;
      }
      const items = scan.matches.slice(offset, offset + PAGE_SIZE).map((pull) => mapPull(call, pull, project));
      return {
        items,
        page,
        hasMore: scan.matches.length > offset + PAGE_SIZE || !scan.exhausted && scan.matches.length >= offset + PAGE_SIZE
      };
    },
    changeRequestContext: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, "project");
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"), selector);
      const number = integer(input, "number");
      const raw = await readPull(ctx, project, number);
      const jiraSettings = input.includeReferences === true && readSettings ? await readSettings().catch(() => ({})) : {};
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const [activities, rawDiff, rawCommits, statuses] = await Promise.all([
        readActivities(ctx, project, number),
        input.includeDiff === true ? ctx.api.text(`${repoPathOf(project)}/pull-requests/${number}/diff`) : Promise.resolve(""),
        readCommits(ctx, project, number),
        raw.fromRef.latestCommit ? readBuildStatusesSafe(ctx, raw.fromRef.latestCommit) : Promise.resolve([])
      ]);
      const diff = rawDiff ? normalizeDiff(rawDiff) : "";
      const parsed = diff ? [...splitDiff(diff).values()].map((entry) => entry.file) : [];
      const { issueComments, reviewComments } = mapPullComments(call, activities, pullUrl);
      const { reviewers, reviewerStates, reviews, verdicts } = mapReviewData(call, raw, activities, pullUrl);
      const ci = mapCI(call, statuses, input.includeCIDetails === true);
      const context = {
        identity: call.identity,
        project,
        changeRequest: mapPull(call, raw, project),
        issueComments,
        reviewComments,
        files: parsed,
        ci,
        commits: mapCommits(project, rawCommits.values),
        commitsComplete: rawCommits.complete,
        verdicts,
        reviewers,
        reviewerStates,
        reviews,
        fetchedAt: Date.now()
      };
      if (diff)
        context.diff = diff;
      if (input.includeReferences === true) {
        const links = jiraLinksFor([raw.fromRef?.displayId ?? "", typeof raw.title === "string" ? raw.title : "", typeof raw.description === "string" ? raw.description : ""], jiraOptionsFromSettings(jiraSettings));
        const references = jiraReferencesFor(links);
        if (references.length > 0)
          context.references = references;
      }
      return context;
    },
    issueComments: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, "project");
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"), selector);
      const number = integer(input, "number");
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const activities = await readActivities(ctx, project, number);
      return mapPullComments(call, activities, pullUrl).issueComments;
    },
    reviewState: async (call, input) => {
      const ctx = ctxOf(call);
      if (!call.session.user?.login)
        throw new CallError("A review needs a signed-in account", 401);
      const selector = selectorOf(input, "project");
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"), selector);
      const number = integer(input, "number");
      const [pull, activities] = await Promise.all([
        readPull(ctx, project, number),
        readActivities(ctx, project, number)
      ]);
      const headSha = (typeof pull.fromRef.latestCommit === "string" ? pull.fromRef.latestCommit : "").toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(headSha)) {
        throw new CallError("The pull request head is unavailable", 502);
      }
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const authorLogin = pull.author?.user?.name ?? pull.author?.user?.slug ?? "";
      const authorText = typeof authorLogin === "string" ? authorLogin : "";
      const viewerIsAuthor = Boolean(authorText && authorText.toLowerCase() === call.session.user.login.toLowerCase());
      const { threads, truncated } = mapReviewThreads(call, activities, pullUrl);
      const draft = drafts.get(reviewDraftKey(call, project, number));
      return {
        connected: true,
        viewerIsAuthor,
        headSha,
        draft: draft ? {
          id: draft.id,
          body: draft.body,
          comments: draft.comments.map((comment) => ({
            id: comment.id,
            path: comment.path,
            side: comment.side,
            line: comment.line,
            startLine: comment.startLine,
            body: comment.body,
            author: comment.author ? { login: comment.author } : null
          }))
        } : null,
        threads,
        truncated
      };
    },
    projectUpstream: async (call) => ({ identity: call.identity, isFork: false, upstream: null }),
    projectBranches: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, "project");
      if (!selector)
        throw new CallError("project is required", 400);
      const owner = normalizeOwner(selector.owner);
      const branches = [];
      let start;
      for (let pageIndex = 0;pageIndex < 20; pageIndex += 1) {
        const page = pageOf(await ctx.api.json("GET", `${restPrefix(owner, selector.name)}/branches`, {
          query: { limit: "100", ...start === undefined ? {} : { start: String(start) } }
        }), "branch page");
        for (const branch of page.values)
          if (typeof branch.displayId === "string" && branch.displayId)
            branches.push(branch.displayId);
        if (page.isLastPage || page.nextPageStart === undefined)
          break;
        start = page.nextPageStart;
      }
      return branches;
    },
    listLabels: labelsUnsupported,
    listReviewerCandidates: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, "project");
      if (!selector)
        throw new CallError("project is required", 400);
      const candidates = [];
      const seen = new Set;
      let start;
      for (let pageIndex = 0;pageIndex < 10; pageIndex += 1) {
        const page = pageOf(await ctx.api.json("GET", "/rest/api/1.0/users", {
          query: { limit: "1000", ...start === undefined ? {} : { start: String(start) } }
        }), "user page");
        for (const user of page.values) {
          if (user.active === false)
            continue;
          if (user.type !== undefined && user.type !== "NORMAL")
            continue;
          const rawLogin = user.name ?? user.slug ?? (user.id !== undefined ? String(user.id) : "");
          const login = typeof rawLogin === "string" ? rawLogin : "";
          if (!login || seen.has(login))
            continue;
          seen.add(login);
          const terms = [
            typeof user.displayName === "string" ? user.displayName.trim() : "",
            login,
            typeof user.emailAddress === "string" ? user.emailAddress.trim() : ""
          ].filter((value) => Boolean(value));
          candidates.push({ id: login, login: [...new Set(terms)].join(" · ") });
        }
        if (page.isLastPage || page.nextPageStart === undefined)
          break;
        start = page.nextPageStart;
      }
      return candidates.sort((left, right) => left.login.localeCompare(right.login));
    },
    readChangeRequestPatch: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"));
      const number = integer(input, "number");
      const patch = normalizeDiff(await ctx.api.text(`${repoPathOf(project)}/pull-requests/${number}/diff`));
      return { patch, meta: { owner: project.owner, repo: project.name, number } };
    },
    readChangeRequestFile: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"));
      const number = integer(input, "number");
      const raw = await readPull(ctx, project, number);
      const path = text(input, "path");
      const status = text(input, "status");
      const originalAt = raw.toRef.latestCommit;
      const modifiedAt = raw.fromRef.latestCommit;
      const [original, modified] = await Promise.all([
        status === "A" || !originalAt ? "" : remoteFile(ctx, project, text(input, "previousPath") || path, originalAt),
        status === "D" || !modifiedAt ? "" : remoteFile(ctx, project, path, modifiedAt)
      ]);
      return { original, modified };
    },
    liveSummaries: async (call, input) => {
      const ctx = ctxOf(call);
      const refsOf = (key) => {
        const value = input[key];
        return (Array.isArray(value) ? value : []).flatMap((ref) => {
          if (Object(ref) !== ref || Array.isArray(ref) || ref === null)
            return [];
          const object = Object(ref);
          const owner = text(object, "owner");
          const repo = text(object, "repo");
          const number = integer(object, "number");
          return owner && repo && number ? [{ owner, repo, number }] : [];
        });
      };
      const summaries = await Promise.all(refsOf("refs").map(async (ref) => {
        try {
          const { project } = await resolveRepo(ctx, "", "", { owner: ref.owner, name: ref.repo });
          const pull = await readPull(ctx, project, ref.number);
          const mapped = mapPull(call, pull, project);
          const [statuses, merge] = await Promise.all([
            pull.fromRef.latestCommit ? readBuildStatusesSafe(ctx, pull.fromRef.latestCommit) : Promise.resolve([]),
            pull.state === "OPEN" ? readMergeCheckSafe(ctx, project, pull.id) : Promise.resolve({ mergeable: null, mergeableState: null })
          ]);
          const ci = mapCI(call, statuses, false);
          return {
            owner: ref.owner,
            repo: ref.repo,
            number: mapped.number,
            state: mapped.state,
            draft: mapped.draft,
            title: mapped.title,
            mergeable: merge.mergeable,
            mergeableState: merge.mergeableState,
            checks: ci?.summary ?? null,
            headSha: mapped.headSha ?? null,
            base: mapped.base
          };
        } catch (error) {
          if (error instanceof CallError && error.status === 401)
            throw error;
          return null;
        }
      }));
      return { summaries: summaries.filter((item) => item !== null), issueSummaries: [] };
    },
    readChangeRequestHead: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, "directory"), text(input, "remote"));
      const pull = await readPull(ctx, project, integer(input, "number"));
      return {
        project: compact(project),
        headSha: (typeof pull.fromRef.latestCommit === "string" ? pull.fromRef.latestCommit : "").toLowerCase(),
        headBranch: typeof pull.fromRef.displayId === "string" ? pull.fromRef.displayId : "",
        headOwner: normalizeOwner(isRecord2(pull.fromRef.repository) && isRecord2(pull.fromRef.repository.project) && typeof pull.fromRef.repository.project.key === "string" ? pull.fromRef.repository.project.key : project.owner)
      };
    }
  };
};

// service/source-control/index.ts
var PROVIDER_TIMEOUT_MARGIN_MS = 500;
var defaultMethodTimeoutMs = (method) => Math.max(1, sourceControlProviderTimeoutMs(method) - PROVIDER_TIMEOUT_MARGIN_MS);
var failureOf = (error) => {
  const message = error.message.slice(0, SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX) || "Unexpected failure";
  if (error instanceof SourceControlForgeError)
    return { message, status: 502, code: "FORGE_UNREACHABLE" };
  if (error instanceof OperationTimeoutError)
    return { message, status: 504, code: "TIMEOUT" };
  if (!(error instanceof CallError))
    return { message, status: 500 };
  const failure = { message, status: error.status };
  if (error.code)
    failure.code = error.code;
  return failure;
};
var createSourceControlProvider = (options = {}) => {
  let hostForge = null;
  const forge = options.forge ?? {
    request: (handle, request) => (hostForge ??= createSourceControlForge({ env: process.env })).request(handle, request)
  };
  const remoteUrl = options.remoteUrl ?? gitRemoteUrl;
  const drafts = options.drafts ?? createDraftStore(process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() ?? "");
  const timeoutFor = options.timeoutFor ?? defaultMethodTimeoutMs;
  const handlers = {
    ...createReadHandlers({ forge, remoteUrl, drafts, readSettings: options.readSettings }),
    ...createMutationHandlers({ forge, remoteUrl, drafts })
  };
  const answer = async (request) => {
    if (!request.session)
      return { ok: false, error: { message: "Every call to this Git host needs a session", status: 400 } };
    const timeoutMs = Math.max(1, timeoutFor(request.method));
    const call = {
      session: request.session,
      identity: { provider: request.provider, instance: request.session.instance },
      deadline: Date.now() + timeoutMs
    };
    try {
      const handler = handlers[request.method];
      if (!handler)
        throw new CallError(`${request.method} is not something this Git host offers`, 501, "UNSUPPORTED");
      const data = await withTimeout(handler(call, request.input), timeoutMs, "Bitbucket did not answer in time.");
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: failureOf(error instanceof Error ? error : new Error(String(error))) };
    }
  };
  const handleSourceControl = async (body) => {
    const request = readSourceControlProviderRequest(body);
    if (!request)
      return null;
    return answer(request);
  };
  return { answer, handleSourceControl };
};
var defaultProvider = createSourceControlProvider();

// service/server.ts
import { createServer } from "node:http";
var MAX_BODY = 512 * 1024;
var BODY_TIMEOUT_MS = 1e4;
var WORK_STATUS_TIMEOUT_MS = 19000;
var DIRECT_ROUTE_TIMEOUT_MS = 19000;
var SOURCE_CONTROL_ROUTE_TIMEOUT_MS = 29000;
var MAX_ERROR = 400;
var HEADERS_TIMEOUT_MS = 1e4;
var REQUEST_TIMEOUT_MS = 30000;
var KEEP_ALIVE_TIMEOUT_MS = 5000;
var answer = (response, status, body) => {
  if (response.writableEnded || response.destroyed)
    return;
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text) });
  response.end(text);
};
var requestFailure = (error) => {
  if (!(error instanceof Error) || error instanceof ForwardError)
    return null;
  const status = typeof error.status === "number" ? error.status : 0;
  if (status === 413)
    return { status, code: "PAYLOAD_TOO_LARGE", message: "The request is too large." };
  if (status === 408)
    return { status, code: "REQUEST_TIMEOUT", message: "The request did not arrive in time." };
  if (status === 400)
    return { status, code: "BAD_REQUEST", message: "The request was cancelled or invalid." };
  return null;
};
var readBody = (request, timeoutMs, maxBytes = MAX_BODY) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  let settled = false;
  let timer;
  const finish = (work) => {
    if (settled)
      return;
    settled = true;
    if (timer !== undefined)
      clearTimeout(timer);
    work();
  };
  const fail = (error) => finish(() => reject(error));
  timer = setTimeout(() => {
    fail(Object.assign(new Error("The request did not arrive in time."), { status: 408 }));
  }, Math.max(1, timeoutMs));
  request.on("data", (chunk) => {
    if (settled)
      return;
    size += chunk.length;
    if (size > maxBytes) {
      chunks.length = 0;
      fail(Object.assign(new Error("The request is too large."), { status: 413 }));
      request.resume();
      return;
    }
    chunks.push(chunk);
  });
  request.on("end", () => finish(() => resolve(Buffer.concat(chunks).toString("utf8"))));
  request.on("error", (error) => fail(error));
  request.on("aborted", () => fail(Object.assign(new Error("The request was cancelled."), { status: 400 })));
  request.on("close", () => {
    if (!settled)
      fail(Object.assign(new Error("The request was cancelled."), { status: 400 }));
  });
});
var answerRequestFailure = (response, request, failure) => {
  if (failure.status === 408)
    response.setHeader("connection", "close");
  answer(response, failure.status, {
    error: {
      code: failure.code,
      message: failure.message.slice(0, MAX_ERROR)
    }
  });
  if (failure.status === 408)
    response.once("finish", () => request.destroy());
};
var runRoute = (timeoutMs, message, work) => withDeadline(timeoutMs, () => withTimeout(work(), timeoutMs, message));
var createServiceServer = ({
  token,
  handleSourceControl,
  workStatus,
  waits,
  mentions,
  bodyTimeoutMs = BODY_TIMEOUT_MS,
  workStatusTimeoutMs = WORK_STATUS_TIMEOUT_MS,
  directTimeoutMs = DIRECT_ROUTE_TIMEOUT_MS,
  sourceControlTimeoutMs = SOURCE_CONTROL_ROUTE_TIMEOUT_MS
}) => {
  const authorized = (request) => token !== "" && request.headers.authorization === `Bearer ${token}`;
  const server = createServer(async (request, response) => {
    if (!authorized(request)) {
      answer(response, 401, { error: { code: "UNAUTHORIZED", message: "The service token is missing." } });
      return;
    }
    if (request.method === "GET" && request.url === "/health") {
      answer(response, 200, { ok: true });
      return;
    }
    if (request.method === "POST" && (request.url === MENTIONS_SEARCH_PATH || request.url === MENTIONS_RESOLVE_PATH)) {
      const path = request.url;
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const reply = await runRoute(directTimeoutMs, "The Bitbucket mentions handler did not answer in time.", () => mentions(path, body));
        answer(response, reply.status, reply.body);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: "TIMEOUT", message: "The Bitbucket mentions handler did not answer in time." } });
          return;
        }
        answer(response, 500, { error: "The Bitbucket Data Center mentions handler failed." });
      }
      return;
    }
    if (request.method === "POST" && (request.url === WAITS_START_PATH || request.url === WAITS_CHECK_PATH || request.url === WAITS_STOP_PATH)) {
      const path = request.url;
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const reply = await runRoute(directTimeoutMs, "The Bitbucket wait handler did not answer in time.", () => waits(path, body));
        answer(response, reply.status, reply.body);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: "TIMEOUT", message: "The Bitbucket wait handler did not answer in time." } });
          return;
        }
        answer(response, 500, { error: "The Bitbucket Data Center wait handler failed." });
      }
      return;
    }
    if (request.method === "POST" && request.url === "/source-control") {
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const result = await runRoute(sourceControlTimeoutMs, "Bitbucket did not answer in time.", () => handleSourceControl(body));
        if (!result) {
          answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not a source-control call." } });
          return;
        }
        answer(response, 200, result);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 200, { ok: false, error: { message: "Bitbucket did not answer in time.", status: 504, code: "TIMEOUT" } });
          return;
        }
        answer(response, 200, { ok: false, error: { message: "The source-control provider failed unexpectedly.", status: 500 } });
      }
      return;
    }
    if (request.method === "POST" && request.url === "/work-status") {
      try {
        const rawBody = await readBody(request, bodyTimeoutMs);
        let input;
        try {
          const parsed = JSON.parse(rawBody);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not a JSON object." } });
            return;
          }
          input = parsed;
        } catch (error) {
          if (error instanceof SyntaxError) {
            answer(response, 400, { error: { code: "BAD_REQUEST", message: "The request is not JSON." } });
            return;
          }
          throw error;
        }
        const result = await runRoute(workStatusTimeoutMs, "Bitbucket did not answer in time.", () => workStatus(input));
        answer(response, 200, result);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: "TIMEOUT", message: "Bitbucket did not answer in time." } });
          return;
        }
        answer(response, 502, { error: { code: "REQUEST_FAILED", message: "The Bitbucket Data Center service could not complete the request." } });
      }
      return;
    }
    answer(response, 404, { error: { code: "NOT_FOUND", message: "Only GET /health, POST /source-control, POST /work-status, POST /waits/* and POST /mentions/* exist." } });
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return server;
};

// service/connection/images.ts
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
var requestBinary = (url, headers) => {
  const timeoutMs = timeoutWithin(IMAGE_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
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
      response.on("aborted", () => fail(new ForwardError("The image could not be loaded.", "IMAGE_FAILED", 502)));
      response.on("close", () => {
        if (!settled && response.complete === false) {
          fail(new ForwardError("The image could not be loaded.", "IMAGE_FAILED", 502));
        }
      });
    };
    const req = httpsRequest2(url, {
      method: "GET",
      headers,
      timeout: timeoutMs,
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
    }, timeoutMs);
    req.on("close", () => clearTimeout(timer));
    req.end();
  });
};
var fetchImage = async (input, options = {}) => {
  let target = validateUrl(input.url, input.server);
  const seen = new Set;
  const ask = options.binary ?? requestBinary;
  for (let redirects = 0;redirects <= MAX_REDIRECTS; redirects += 1) {
    if (seen.has(target.href))
      throw new ForwardError("The image URL redirects in a loop.", "IMAGE_FAILED", 502);
    seen.add(target.href);
    const headers = {
      accept: "image/*,*/*;q=0.8",
      "user-agent": "Mozilla/5.0 (compatible; OpenChamber Bitbucket Data Center)",
      authorization: `Bearer ${input.token}`
    };
    const answer = await ask(target, headers);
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
    if (answer.status < 200 || answer.status >= 300) {
      throw new ForwardError(`The image host answered ${answer.status}.`, "IMAGE_FAILED", 502);
    }
    const mime = String(answer.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!mime.startsWith("image/"))
      throw new ForwardError("The URL did not return an image.", "NOT_IMAGE", 415);
    if (answer.body.length > MAX_IMAGE_BYTES)
      throw new ForwardError("The image is too large.", "IMAGE_TOO_LARGE", 413);
    if (answer.body.length === 0)
      throw new ForwardError("The image is empty.", "IMAGE_FAILED", 502);
    return { dataUrl: `data:${mime};base64,${answer.body.toString("base64")}` };
  }
  throw new ForwardError("The image redirected too many times.", "IMAGE_FAILED", 502);
};

// src/shared/work-status-mapping.ts
var textValue = (value, fallback = "") => typeof value === "string" ? value : fallback;
var knownState = (value) => value === "MERGED" || value === "DECLINED" || value === "SUPERSEDED" ? value : "OPEN";
var isoDate = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || Math.abs(value) > 8640000000000000)
    return "";
  try {
    return new Date(value).toISOString();
  } catch {
    return "";
  }
};
var toUser = (user) => {
  const raw = user && typeof user === "object" ? user : undefined;
  const name = textValue(raw?.name);
  const slug = textValue(raw?.slug);
  const id = slug || name || (raw?.id !== undefined ? String(raw.id) : "");
  const display = textValue(raw?.displayName) || name || id;
  return {
    id,
    display_name: display,
    ...name ? { nickname: name } : {}
  };
};
var participant = (entry) => {
  const raw = entry && typeof entry === "object" ? entry : undefined;
  const status = raw?.status;
  return {
    user: toUser(raw?.user),
    role: raw?.role === "REVIEWER" ? "REVIEWER" : "PARTICIPANT",
    approved: status === "APPROVED" || raw?.approved === true,
    state: status === "APPROVED" ? "approved" : status === "NEEDS_WORK" ? "changes_requested" : null
  };
};
var toPullRequest = (pr, origin) => {
  const pull = pr && typeof pr === "object" ? pr : {};
  const fromRef = pull.fromRef && typeof pull.fromRef === "object" ? pull.fromRef : undefined;
  const toRef = pull.toRef && typeof pull.toRef === "object" ? pull.toRef : undefined;
  const repository = toRef?.repository && typeof toRef.repository === "object" ? toRef.repository : undefined;
  const project = repository?.project && typeof repository.project === "object" ? repository.project : undefined;
  const projectKey = textValue(project?.key);
  const slug = textValue(repository?.slug);
  const id = typeof pull.id === "number" && Number.isFinite(pull.id) ? pull.id : 0;
  const fromCommit = textValue(fromRef?.latestCommit);
  const toCommit = textValue(toRef?.latestCommit);
  const authorEntry = pull.author && typeof pull.author === "object" ? pull.author : undefined;
  const author = authorEntry?.user && typeof authorEntry.user === "object" ? authorEntry.user : undefined;
  const reviewers = Array.isArray(pull.reviewers) ? pull.reviewers.filter((entry) => Boolean(entry && typeof entry === "object")) : [];
  const commentCount = pull.properties && typeof pull.properties === "object" && typeof pull.properties.commentCount === "number" && Number.isFinite(pull.properties.commentCount) ? pull.properties.commentCount : 0;
  const taskCount = pull.properties && typeof pull.properties === "object" && typeof pull.properties.openTaskCount === "number" && Number.isFinite(pull.properties.openTaskCount) ? pull.properties.openTaskCount : 0;
  return {
    id,
    title: textValue(pull.title),
    description: textValue(pull.description),
    state: knownState(pull.state),
    draft: pull.draft === true,
    author: toUser(author),
    source: {
      branch: { name: textValue(fromRef?.displayId) },
      ...fromCommit ? { commit: { hash: fromCommit } } : {}
    },
    destination: {
      branch: { name: textValue(toRef?.displayId) },
      ...toCommit ? { commit: { hash: toCommit } } : {},
      repository: { full_name: `${projectKey}/${slug}` }
    },
    reviewers: reviewers.map((entry) => toUser(entry.user)),
    participants: [authorEntry, ...reviewers].filter((entry) => Boolean(entry && typeof entry === "object")).map(participant),
    comment_count: commentCount,
    task_count: taskCount,
    created_on: isoDate(pull.createdDate),
    updated_on: isoDate(pull.updatedDate),
    links: { html: { href: `${origin}/projects/${projectKey}/repos/${slug}/pull-requests/${id}` } },
    instance: { kind: "dc", origin },
    ...typeof pull.version === "number" && Number.isFinite(pull.version) ? { version: pull.version } : {}
  };
};
var DC_STRATEGIES = {
  "no-ff": "merge_commit",
  squash: "squash",
  ff: "fast_forward",
  "ff-only": "fast_forward_only",
  "rebase-no-ff": "rebase_merge",
  "rebase-ff-only": "rebase_fast_forward",
  "squash-ff-only": "squash_fast_forward"
};
var strategyOf = (id) => DC_STRATEGIES[id] ?? id;
var strategyId = (strategy) => Object.entries(DC_STRATEGIES).find(([, name]) => name === strategy)?.[0] ?? strategy;
var repoPath = (repo) => repo.owner.startsWith("~") ? `/rest/api/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}` : `/rest/api/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}`;
var prPath = (repo, id) => `${repoPath(repo)}/pull-requests/${id}`;
var conditionsPath = (repo) => repo.owner.startsWith("~") ? `/rest/default-reviewers/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}/conditions` : `/rest/default-reviewers/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}/conditions`;
var matches = (matcher, branch) => {
  if (!matcher)
    return false;
  if (matcher.id === "ANY_REF_MATCHER_ID")
    return true;
  if (!branch)
    return false;
  for (const ref of [branch, `refs/heads/${branch}`, matcher.displayId ?? ""]) {
    if (!ref)
      continue;
    if (matcher.id === ref)
      return true;
    if (matcher.id.includes("*")) {
      const pattern = `^${matcher.id.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`;
      if (new RegExp(pattern).test(ref))
        return true;
    }
  }
  return false;
};

// service/work-status/api.ts
var fail = (error) => {
  if (error instanceof ForwardError)
    throw error;
  if (error instanceof CallError) {
    const code = error.status === 403 ? "DC403" : error.code ?? "REQUEST_FAILED";
    throw new ForwardError(error.message, code, error.status || 502);
  }
  throw new ForwardError(error instanceof Error ? error.message : String(error), "REQUEST_FAILED", 502);
};
var createWorkStatusHandler = ({
  config,
  forward: forward2 = forward,
  fetchImage: fetchImage2 = fetchImage,
  emit = async () => {
    return;
  }
}) => {
  const identities = new Map;
  const identityFor = (settings) => {
    const key = `${settings.server}\x00${settings.token}`;
    const cached = identities.get(key);
    if (cached)
      return cached;
    const pending = (async () => {
      const { login, raw } = await readCurrentUser(forward2, settings.server, settings.token);
      const user = raw?.name ? toUser(raw) : { id: login, display_name: settings.account || login, nickname: login };
      return {
        login,
        user,
        providerUser: { id: typeof raw?.id === "number" ? raw.id : login, login }
      };
    })().catch((error) => {
      identities.delete(key);
      throw error;
    });
    identities.set(key, pending);
    return pending;
  };
  const connect = async (request) => {
    const current = config.read();
    const server = normalizeServer(request.server);
    const token = request.token?.trim() || current?.token || "";
    if (!server || !token)
      throw new ForwardError("Enter the server URL and HTTP access token.", "NOT_CONFIGURED", 409);
    const account = await config.probe(server, token);
    config.save({ server, token, account });
    await emit("config-changed").catch(() => {});
    return config.publicView();
  };
  const image = async (request) => {
    const settings = config.read();
    if (!settings)
      throw new ForwardError("Set the server URL and HTTP access token in Work Status settings.", "NOT_CONFIGURED", 409);
    try {
      return await fetchImage2({ server: settings.server, token: settings.token, url: request.url ?? "" });
    } catch (error) {
      if (error instanceof ForwardError)
        throw error;
      throw new ForwardError("The image could not be loaded.", "IMAGE_FAILED", 502);
    }
  };
  const contextFor = async (repo) => {
    const settings = config.read();
    if (!settings)
      throw new ForwardError("Set the server URL and HTTP access token in Work Status settings.", "NOT_CONFIGURED", 409);
    if (!repo?.instance || normalizeServer(repo.instance.origin) !== settings.server) {
      throw new ForwardError("The server URL changed; reload Work Status.", "SERVER_CHANGED", 409);
    }
    const identity = await identityFor(settings);
    const synthetic = `${settings.server}/scm/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.slug)}.git`;
    const forge = {
      request: async (_handle, request) => {
        const answer = await forward2({
          server: settings.server,
          token: settings.token,
          method: request.method,
          path: request.path,
          query: request.query,
          accept: request.headers?.accept,
          body: request.body
        });
        return { status: answer.status, headers: answer.headers ?? {}, body: answer.body };
      }
    };
    const call = {
      session: { instance: settings.server, handle: "work-status", user: identity.providerUser },
      identity: { provider: "ext-bitbucket", instance: settings.server }
    };
    const api = createApi(call, forge, { retryReads: false });
    const ctx = { call, api, remoteUrl: async () => synthetic };
    return { ctx, identity, settings };
  };
  const requestApi = async (ctx, method, path, options = {}) => {
    try {
      return await ctx.api.request(method, path, {
        ...options.query ? { query: options.query } : {},
        ...options.accept ? { accept: options.accept } : {},
        ...options.body !== undefined ? { body: options.body } : {}
      });
    } catch (error) {
      return fail(error);
    }
  };
  const json = async (ctx, method, path, options = {}) => {
    const answer = await requestApi(ctx, method, path, options);
    if (!answer.body)
      return null;
    try {
      return JSON.parse(answer.body);
    } catch {
      throw new ForwardError("Bitbucket returned an unreadable answer.", "BAD_RESPONSE", 502);
    }
  };
  const resolveWorkStatusRepo = async (ctx, repo) => {
    try {
      return await resolveRepo(ctx, "", "origin", { owner: repo.owner, name: repo.slug });
    } catch (error) {
      return fail(error);
    }
  };
  const pullForAction = async (ctx, project, repo, id) => {
    const raw = await readPull(ctx, project, id);
    return toPullRequest(raw, repo.instance.origin);
  };
  const setReview = async (args) => {
    const pr = await pullForAction(args.ctx, args.project, args.repo, args.id);
    await requestApi(args.ctx, "PUT", `${prPath(args.repo, args.id)}/participants/${encodeURIComponent(args.identity.user.id)}`, {
      query: { version: String(pr.version ?? 0) },
      body: { status: args.status }
    });
    return { status: args.status };
  };
  return async (request) => {
    if (request.action === "ping")
      return { ok: true };
    if (request.action === "config")
      return config.publicView();
    if (request.action === "connect")
      return connect(request);
    if (request.action === "image")
      return image(request);
    try {
      if (!request.repo)
        throw new ForwardError("The request needs a repository.", "BAD_REQUEST", 400);
      const repo = request.repo;
      const { ctx, identity } = await contextFor(repo);
      const project = (await resolveWorkStatusRepo(ctx, repo)).project;
      switch (request.action) {
        case "me":
          return identity.user;
        case "repository": {
          const info = recordOf(await json(ctx, "GET", repoPath(repo)), "repository answer");
          const branch = await readDefaultBranchSafe(ctx, project);
          const owner = typeof info.project?.key === "string" && info.project.key ? info.project.key : repo.owner;
          const slug = typeof info.slug === "string" && info.slug ? info.slug : repo.slug;
          return { full_name: `${owner}/${slug}`, ...branch ? { mainbranch: { name: branch } } : {} };
        }
        case "mergeStrategies": {
          const settings = recordOf(await json(ctx, "GET", `${repoPath(repo)}/settings/pull-requests`, { accept: "application/json" }), "merge settings answer");
          const mergeConfig = isRecord2(settings.mergeConfig) ? settings.mergeConfig : {};
          const entries = recordsOf(mergeConfig.strategies);
          const enabled = [...new Set(entries.filter((entry) => entry.enabled !== false && typeof entry.id === "string" && entry.id).map((entry) => entry.id))];
          const defaultId = isRecord2(mergeConfig.defaultStrategy) && typeof mergeConfig.defaultStrategy.id === "string" && mergeConfig.defaultStrategy.id ? mergeConfig.defaultStrategy.id : undefined;
          const strategies = enabled.map(strategyOf);
          const fallback = strategyOf(defaultId ?? enabled[0] ?? "no-ff");
          if (!strategies.includes(fallback))
            strategies.unshift(fallback);
          return { strategies, fallback };
        }
        case "mergeCheck":
          return recordOf(await json(ctx, "GET", `${prPath(repo, request.id ?? 0)}/merge`, { accept: "application/json" }), "merge check answer");
        case "branchPullRequest":
        case "pullRequestForBranch": {
          const page = pageOf(await json(ctx, "GET", `${repoPath(repo)}/pull-requests`, {
            query: { at: `refs/heads/${request.branch ?? ""}`, direction: "OUTGOING", state: "OPEN", limit: "1" },
            accept: "application/json"
          }), "pull request page");
          const found = page.values[0];
          if (!found)
            return null;
          if (typeof found.id !== "number" || !Number.isFinite(found.id) || !isRecord2(found.fromRef) || !isRecord2(found.toRef)) {
            throw new ForwardError("Bitbucket returned an incomplete pull request.", "BAD_RESPONSE", 502);
          }
          return toPullRequest(found, repo.instance.origin);
        }
        case "statuses": {
          const hash = request.hash;
          if (!hash)
            return [];
          const raw = await readBuildStatusesSafe(ctx, hash);
          return raw.map((status) => {
            const key = typeof status.key === "string" ? status.key : "";
            const name = typeof status.name === "string" ? status.name : key;
            const rawState = typeof status.state === "string" ? status.state.toUpperCase() : "";
            const state = rawState === "SUCCESSFUL" ? "SUCCESSFUL" : rawState === "FAILED" || rawState === "ERROR" ? "FAILED" : rawState === "INPROGRESS" ? "INPROGRESS" : "STOPPED";
            return {
              key,
              name,
              state,
              url: typeof status.url === "string" ? status.url : "",
              ...typeof status.description === "string" && status.description ? { description: status.description } : {},
              ...typeof status.dateAdded === "number" && Number.isFinite(status.dateAdded) ? { dateAdded: status.dateAdded } : {}
            };
          });
        }
        case "diff": {
          const answer = await requestApi(ctx, "GET", `${prPath(repo, request.id ?? 0)}/diff`, { accept: "text/plain" });
          return answer.body;
        }
        case "defaultReviewers": {
          const [conditionsValue, rawRepoValue] = await Promise.all([
            json(ctx, "GET", conditionsPath(repo), { accept: "application/json" }).catch(() => []),
            json(ctx, "GET", repoPath(repo))
          ]);
          const conditions = recordsOf(conditionsValue);
          const rawRepo = recordOf(rawRepoValue, "repository answer");
          const chosen = new Map;
          for (const condition of conditions) {
            const scope = condition.scope && typeof condition.scope === "object" ? condition.scope : undefined;
            if (!scope)
              continue;
            const inScope = scope.type === "REPOSITORY" ? scope.resourceId === rawRepo.id : scope.type === "PROJECT" && rawRepo.project ? scope.resourceId === rawRepo.project.id : false;
            if (!inScope || !matches(condition.sourceRefMatcher, request.source) || !matches(condition.targetRefMatcher, request.destination))
              continue;
            for (const user of recordsOf(condition.reviewers)) {
              if (user.active === false)
                continue;
              const normalized = toUser(user);
              if (normalized.id)
                chosen.set(normalized.id, normalized);
            }
          }
          return [...chosen.values()];
        }
        case "createPullRequest": {
          const input = request.input;
          const repository = repo.owner.startsWith("~") ? { slug: repo.slug } : { slug: repo.slug, project: { key: repo.owner.toUpperCase() } };
          const ref = (name) => ({ id: `refs/heads/${name}`, repository });
          const raw = await json(ctx, "POST", `${repoPath(repo)}/pull-requests`, {
            body: {
              title: input.title ?? "",
              description: input.description ?? "",
              fromRef: ref(input.source ?? ""),
              toRef: ref(input.destination ?? ""),
              reviewers: (input.reviewers ?? []).map((id) => ({ user: { name: id } })),
              ...input.draft ? { draft: true } : {}
            }
          });
          return toPullRequest(recordOf(raw, "pull request answer"), repo.instance.origin);
        }
        case "updatePullRequest": {
          const pr = request.pr;
          const changes = request.changes ?? {};
          const current = await json(ctx, "GET", prPath(repo, pr.id));
          const version = pr.version ?? current.version ?? 0;
          const raw = await json(ctx, "PUT", prPath(repo, pr.id), {
            query: { version: String(version) },
            body: {
              version,
              title: changes.title ?? pr.title,
              description: changes.description ?? pr.description,
              reviewers: (changes.reviewers ?? pr.reviewers.map((user) => user.id)).map((id) => ({ user: { name: id } })),
              ...changes.draft === undefined ? {} : { draft: changes.draft }
            }
          });
          return toPullRequest(recordOf(raw, "pull request answer"), repo.instance.origin);
        }
        case "approve":
          return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? "APPROVED" : "UNAPPROVED" });
        case "requestChanges":
          return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? "NEEDS_WORK" : "UNAPPROVED" });
        case "decline": {
          const pr = await pullForAction(ctx, project, repo, request.id ?? 0);
          await requestApi(ctx, "POST", `${prPath(repo, pr.id)}/decline`, { query: { version: String(pr.version ?? 0) } });
          return {};
        }
        case "merge": {
          const pr = await pullForAction(ctx, project, repo, request.id ?? 0);
          const version = pr.version ?? 0;
          const answer = await requestApi(ctx, "POST", `${prPath(repo, pr.id)}/merge`, {
            query: { version: String(version) },
            body: { version, strategyId: strategyId(request.strategy ?? "merge_commit") }
          });
          return { queued: answer.status === 202 };
        }
        default:
          throw new ForwardError(`${request.action} is not a service action`, "BAD_REQUEST", 400);
      }
    } catch (error) {
      return fail(error);
    }
  };
};

// service/connection/direct.ts
import { execFile as execFile2 } from "node:child_process";
var runGit = (directory, args) => new Promise((resolve, reject) => {
  execFile2("git", ["-C", directory, ...args], { timeout: timeoutWithin(5000), env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout) => {
    if (error)
      reject(error);
    else
      resolve(stdout.trim());
  });
});
var directContext = (settings, forward) => {
  const forge = {
    request: async (_handle, request) => {
      const answer = await forward({
        server: settings.server,
        token: settings.token,
        method: request.method,
        path: request.path,
        query: request.query,
        accept: request.headers?.accept,
        body: request.body
      });
      return { status: answer.status, headers: answer.headers ?? {}, body: answer.body };
    }
  };
  const call = {
    session: { instance: settings.server, handle: "service", user: null },
    identity: { provider: "ext-bitbucket", instance: settings.server }
  };
  return { call, api: createApi(call, forge, { retryReads: false }), remoteUrl: async () => "" };
};

// service/agent/mentions.ts
var SEARCH_PAGE_SIZE = 100;
var SEARCH_PAGES_MAX = 50;
var QUERY_MAX_LENGTH = 2000;
var QUERY_TOKENS_MAX = 64;
var TIMEOUT_RESERVE_MS = 150;
var SEARCH_BUDGET_MS = Math.max(1, MENTIONS_SEARCH_TIMEOUT_MS - TIMEOUT_RESERVE_MS);
var RESOLVE_BUDGET_MS = Math.max(1, MENTIONS_RESOLVE_TIMEOUT_MS - TIMEOUT_RESERVE_MS);
var readJson = (body) => {
  try {
    const parsed = JSON.parse(body);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
var clip = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
var authorName = (pr) => pr.author?.user?.displayName || pr.author?.user?.name || pr.author?.user?.slug || "";
var prTitle = (pr) => (typeof pr.title === "string" ? pr.title.trim() : "") || `Pull request #${pr.id}`;
var prStateCode = (pr) => {
  const state = typeof pr.state === "string" ? pr.state.trim() : "";
  return state ? state.toUpperCase() : "OPEN";
};
var prState = (pr) => pr.draft ? "draft" : prStateCode(pr).toLowerCase();
var prUrl = (settings, repo, pr) => `${settings.server}${webPath(repo.owner, repo.slug)}/pull-requests/${pr.id}`;
var prSubtitle = (pr) => [`#${pr.id}`, prState(pr), pr.fromRef?.displayId && pr.toRef?.displayId ? `${pr.fromRef.displayId} → ${pr.toRef.displayId}` : "", authorName(pr)].filter(Boolean).join(" · ");
var stateOf = (value) => {
  switch (value) {
    case "open":
      return "OPEN";
    case "merged":
      return "MERGED";
    case "declined":
      return "DECLINED";
    case "all":
      return "ALL";
    default:
      return null;
  }
};
var parseQuery = (query, allowFilters) => {
  const filters = {
    state: "OPEN",
    draftOnly: false,
    text: [],
    title: [],
    description: [],
    author: [],
    reviewer: [],
    branch: [],
    base: [],
    ticket: []
  };
  for (const raw of query.toLowerCase().split(/[\s,]+/)) {
    const part = raw.trim();
    if (!part)
      continue;
    if (!allowFilters) {
      filters.text.push(part);
      continue;
    }
    const colon = part.indexOf(":");
    if (colon > 0) {
      const key = part.slice(0, colon);
      const value = part.slice(colon + 1);
      if (value) {
        if (key === "is" && value === "draft") {
          filters.state = "OPEN";
          filters.draftOnly = true;
          continue;
        }
        if (key === "is" || key === "state") {
          const next = stateOf(value);
          if (next) {
            filters.state = next;
            continue;
          }
        } else if (key === "author") {
          filters.author.push(value);
          continue;
        } else if (key === "reviewer") {
          filters.reviewer.push(value);
          continue;
        } else if (key === "branch") {
          filters.branch.push(value);
          continue;
        } else if (key === "base") {
          filters.base.push(value);
          continue;
        } else if (key === "ticket" || key === "key") {
          filters.ticket.push(value);
          continue;
        } else if (key === "title") {
          filters.title.push(value);
          continue;
        } else if (key === "description" || key === "desc") {
          filters.description.push(value);
          continue;
        }
      }
    }
    filters.text.push(part);
  }
  return filters;
};
var personText = (user) => [user?.displayName, user?.name, user?.slug, user?.id !== undefined ? String(user.id) : ""].filter((value) => typeof value === "string" && value !== "").join(" ").toLowerCase();
var escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var hasJiraKey = (text, key) => new RegExp(`(^|[^a-z0-9_])${escapeRegExp(key)}(?![a-z0-9_])`, "i").test(text);
var matchesFilters = (pr, filters) => {
  if (filters.state !== "ALL" && prStateCode(pr) !== filters.state)
    return false;
  if (filters.draftOnly && pr.draft !== true)
    return false;
  const branch = typeof pr.fromRef?.displayId === "string" ? pr.fromRef.displayId.toLowerCase() : "";
  const base = typeof pr.toRef?.displayId === "string" ? pr.toRef.displayId.toLowerCase() : "";
  const title = typeof pr.title === "string" ? pr.title.toLowerCase() : "";
  const description = typeof pr.description === "string" ? pr.description.toLowerCase() : "";
  const author = personText(pr.author?.user);
  if (!filters.author.every((needle) => author.includes(needle)))
    return false;
  if (!filters.reviewer.every((needle) => recordsOf(pr.reviewers).some((entry) => personText(entry.user).includes(needle))))
    return false;
  if (!filters.branch.every((needle) => branch.includes(needle)))
    return false;
  if (!filters.base.every((needle) => base.includes(needle)))
    return false;
  if (!filters.title.every((needle) => title.includes(needle)))
    return false;
  if (!filters.description.every((needle) => description.includes(needle)))
    return false;
  const jiraText = `${branch}
${title}
${description}`;
  if (!filters.ticket.every((key) => hasJiraKey(jiraText, key)))
    return false;
  const searchable = `#${pr.id} ${title}
${description}
${branch}
${base}
${author}`;
  return filters.text.every((token) => searchable.includes(token) || token.startsWith("#") && searchable.includes(token.slice(1)));
};
var sourceRepoOf = (pr, target) => {
  const repository = pr.fromRef?.repository;
  if (!isRecord2(repository))
    return null;
  const project = isRecord2(repository.project) ? repository.project : null;
  const owner = typeof project?.key === "string" ? project.key.toUpperCase() : "";
  const slug = typeof repository.slug === "string" ? repository.slug : "";
  if (!owner || !slug)
    return null;
  const source = `${owner}/${slug}`;
  return source.toLowerCase() === `${target.owner}/${target.slug}`.toLowerCase() ? null : source;
};
var repoFor = async (settings, directory, git) => {
  try {
    const remote = await git(directory, ["remote", "get-url", "--", "origin"]);
    const parsed = parseBitbucketRemote(remote, settings.server);
    return parsed ? { owner: parsed.owner, slug: parsed.slug } : null;
  } catch {
    return null;
  }
};
var mentionId = (repo, pr) => clip(`${repo.owner}/${repo.slug}#${pr.id}`, MENTION_ID_MAX);
var parseMentionId = (value) => {
  const match = /^(.+?)#(\d+)$/.exec(value.trim());
  if (!match?.[1] || !match[2])
    return null;
  const parts = match[1].split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1])
    return null;
  if (parts.some((part) => part === "." || part === ".." || /[\s\\\x00-\x1f\x7f]/.test(part)))
    return null;
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number <= 0)
    return null;
  return { repo: { owner: parts[0], slug: parts[1] }, number };
};
var search = async (body, settings, directory, forward, git) => {
  const request = readJson(body);
  if (!request || typeof request.query !== "string")
    return { status: 400, body: { error: "invalid-request" } };
  const rawQuery = request.query.trim();
  if (rawQuery.length > QUERY_MAX_LENGTH)
    return { status: 400, body: { error: "invalid-request" } };
  if (rawQuery.split(/[\s,]+/).filter(Boolean).length > QUERY_TOKENS_MAX)
    return { status: 400, body: { error: "invalid-request" } };
  const scope = /^(pr|jira):([\s\S]*)$/i.exec(rawQuery);
  if (scope?.[1]?.toLowerCase() === "jira")
    return { status: 200, body: { items: [] } };
  if (!settings || !directory)
    return { status: 200, body: { items: [] } };
  const repo = await repoFor(settings, directory, git);
  if (!repo)
    return { status: 200, body: { items: [] } };
  const query = scope ? (scope[2] ?? "").trim() : rawQuery;
  const ctx = directContext(settings, forward);
  const listPath = `${restPrefix(repo.owner, repo.slug)}/pull-requests`;
  const itemFor = (pr) => {
    const item = {
      id: mentionId(repo, pr),
      title: clip(prTitle(pr), MENTION_TITLE_MAX),
      url: clip(prUrl(settings, repo, pr), 2000)
    };
    const subtitle = prSubtitle(pr);
    if (subtitle)
      item.subtitle = clip(subtitle, MENTION_TITLE_MAX);
    return item;
  };
  const numeric = /^#?(\d+)$/.exec(query);
  if (numeric?.[1]) {
    const number = Number(numeric[1]);
    if (!Number.isSafeInteger(number) || number <= 0)
      return { status: 200, body: { items: [] } };
    try {
      const value = await ctx.api.json("GET", `${listPath}/${number}`, { accept: "application/json" });
      const pr = recordOf(value, "pull request answer");
      if (typeof pr.id === "number" && Number.isFinite(pr.id)) {
        return { status: 200, body: { items: [itemFor(pr)] } };
      }
    } catch {}
    return { status: 200, body: { items: [] } };
  }
  const filters = parseQuery(query, scope?.[1]?.toLowerCase() === "pr");
  const seen = new Set;
  const items = [];
  const consider = (pr) => {
    if (typeof pr.id !== "number" || !Number.isFinite(pr.id) || seen.has(pr.id))
      return;
    if (!matchesFilters(pr, filters))
      return;
    seen.add(pr.id);
    items.push(itemFor(pr));
  };
  let start;
  for (let pages = 0;pages < SEARCH_PAGES_MAX && items.length < MENTIONS_ITEMS_MAX; pages += 1) {
    let page;
    try {
      ensureDeadline(undefined, "Pull request mention search did not finish in time.");
      page = pageOf(await ctx.api.json("GET", listPath, {
        query: {
          state: filters.state,
          limit: String(SEARCH_PAGE_SIZE),
          order: "NEWEST",
          ...start === undefined ? {} : { start: String(start) }
        },
        accept: "application/json"
      }), "pull request page");
    } catch {
      break;
    }
    for (const pr of page.values) {
      if (items.length >= MENTIONS_ITEMS_MAX)
        break;
      consider(pr);
    }
    if (items.length >= MENTIONS_ITEMS_MAX)
      break;
    const next = page.isLastPage ? undefined : page.nextPageStart;
    if (next === undefined || next <= (start ?? 0))
      break;
    start = next;
  }
  return { status: 200, body: { items } };
};
var resolve = async (body, settings, forward, jiraSettings = {}) => {
  const request = readJson(body);
  const id = request && typeof request.id === "string" ? request.id.trim() : "";
  if (!id)
    return { status: 400, body: { error: "invalid-request" } };
  if (!settings)
    return { status: 503, body: { error: "not-configured" } };
  const parsed = parseMentionId(id);
  if (!parsed)
    return { status: 404, body: { error: "not-found" } };
  const ctx = directContext(settings, forward);
  let pr;
  try {
    const value = await ctx.api.json("GET", `${restPrefix(parsed.repo.owner, parsed.repo.slug)}/pull-requests/${parsed.number}`, { accept: "application/json" });
    pr = recordOf(value, "pull request answer");
    if (typeof pr.id !== "number" || !Number.isFinite(pr.id))
      throw new CallError("Bitbucket returned an incomplete pull request.", 502, "BAD_RESPONSE");
  } catch (error) {
    if (error instanceof CallError && error.status === 404)
      return { status: 404, body: { error: "not-found" } };
    return { status: 502, body: { error: "request-failed" } };
  }
  const title = typeof pr.title === "string" ? pr.title : `Pull request #${pr.id}`;
  const jiraLinks = jiraLinksFor([pr.fromRef?.displayId ?? "", typeof pr.title === "string" ? pr.title : "", typeof pr.description === "string" ? pr.description : ""], jiraOptionsFromSettings(jiraSettings));
  const sourceRepo = sourceRepoOf(pr, parsed.repo);
  const jira = jiraLinks.length > 0 ? [`Jira: ${jiraLinks.map((link) => `${link.key} — ${link.url}`).join(", ")}`] : [];
  const header = [
    `Bitbucket pull request ${parsed.repo.owner}/${parsed.repo.slug}#${pr.id}: ${title}`,
    `URL: ${prUrl(settings, parsed.repo, pr)}`,
    `Branches: ${pr.fromRef?.displayId ?? "?"} → ${pr.toRef?.displayId ?? "?"}`,
    ...sourceRepo ? [`Source repository: ${sourceRepo}`] : [],
    ...jira,
    `Author: ${authorName(pr) || "unknown"}. State: ${pr.draft ? "DRAFT" : pr.state}.`,
    "",
    typeof pr.description === "string" && pr.description ? pr.description : "(no description)"
  ].join(`
`);
  return { status: 200, body: { text: clip(header, MENTION_TEXT_MAX) } };
};
var createMentionsHandler = (options) => {
  const forward2 = options.forward ?? forward;
  const git = options.git ?? runGit;
  const searchBudgetMs = Math.max(1, options.searchBudgetMs ?? SEARCH_BUDGET_MS);
  const resolveBudgetMs = Math.max(1, options.resolveBudgetMs ?? RESOLVE_BUDGET_MS);
  const readJiraSettings = async () => {
    if (!options.readSettings)
      return {};
    try {
      return await options.readSettings();
    } catch {
      return {};
    }
  };
  return async (path, body) => {
    const settings = options.config.read();
    const stored = settings ? { server: settings.server, token: settings.token } : null;
    if (path === MENTIONS_SEARCH_PATH) {
      const request = readJson(body);
      const directory = request && typeof request.directory === "string" && request.directory ? request.directory : null;
      return withDeadline(searchBudgetMs, () => search(body, stored, directory, forward2, git));
    }
    if (path === MENTIONS_RESOLVE_PATH) {
      return withDeadline(resolveBudgetMs, async () => resolve(body, stored, forward2, stored ? await readJiraSettings() : {}));
    }
    return { status: 404, body: { error: "Not found." } };
  };
};

// service/agent/instructions.ts
var BITBUCKET_INSTRUCTIONS = `You are working in a project connected to Bitbucket Data Center through the Bitbucket Data Center extension.

Waiting:
- Use OpenChamber waits instead of polling or sleeping when you need to wait for Bitbucket events.
- bitbucket/ci waits until build statuses for a commit or branch settle; it ends after 30 minutes with no status.
- bitbucket/review waits for approval, changes requested, or the pull request closing.
- bitbucket/merge waits until the pull request is ready to merge, merged, or declined.
- bitbucket/comment waits for a new pull request comment or thread reply, or the pull request closing.
- Omit repo, branch or number when the session origin remote, checked-out branch or branch pull request is the intended target; pass them to watch another repository or pull request. Waits use the connection saved in Work Status; if a wait reports that Bitbucket is not connected, ask the user to connect in Work Status settings.

Bitbucket Data Center:
- Refer to change requests as pull requests (#123). Pull request URLs use /projects/{project}/repos/{repo}/pull-requests/{id}.
- Bitbucket Data Center has no pull request labels.
- Merge strategies are repository-wide, and Bitbucket cannot delete the source branch per merge.
- An HTTP access token may be refused for merge because Data Center requires a commit author; do not retry blindly—report the error and suggest merging in Bitbucket.
- Pull request comment mentions are plain text; the extension does not autocomplete Bitbucket users in pull request comments.
- A Bitbucket pull request chip or @ mention attached to the conversation includes the title, URL, source and target branches, source repository when it differs from the target, author, state, description, and any linked Jira keys and URLs. A chip handed over from Work Status also includes the available diff; otherwise inspect the source branch with git when asked to review it.`;
var installInstructions = async (host) => {
  await host.setInstructions(null, BITBUCKET_INSTRUCTIONS);
};

// service/agent/waits.ts
import { createHash } from "node:crypto";
var WAIT_TIMEOUT_RESERVE_MS = 150;
var WAIT_BUDGET_MS = Math.max(1, WAIT_REQUEST_TIMEOUT_MS - WAIT_TIMEOUT_RESERVE_MS);
var CI_QUIET_LIMIT_MS = 30 * 60000;
var CI_QUIET_MINUTES = Math.round(CI_QUIET_LIMIT_MS / 60000);
var TERMINAL_CI_STATES = new Set(["SUCCESSFUL", "FAILED", "ERROR", "STOPPED", "CANCELLED"]);
var RATE_LIMITED = "rate-limited";
var truncate = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
var messageOf = (error) => error instanceof Error ? error.message : String(error);
var fail2 = (error) => ({ ok: false, error: truncate(error, WAIT_ERROR_MAX) });
var fired = (id, summary) => ({
  id,
  fired: true,
  summary: truncate(summary, WAIT_SUMMARY_MAX)
});
var baseLabel = (state) => state.kind === "ci" ? `${state.owner}/${state.slug}@${state.commit.slice(0, 7)}` : `${state.owner}/${state.slug}#${state.number}`;
var resolveWorkspace = async (settings, args, directory, git) => {
  const repoArg = typeof args.repo === "string" ? args.repo.trim() : "";
  let owner;
  let slug;
  if (repoArg) {
    const parsed = parseBitbucketRepoInput(repoArg, settings.server);
    if (!parsed)
      throw new Error(`repo must be PROJECT/repo or a clone URL for ${settings.server}.`);
    owner = parsed.owner;
    slug = parsed.slug;
  } else {
    if (!directory)
      throw new Error("Pass repo as PROJECT/repo, or start the wait from a project session.");
    let remote;
    try {
      remote = await git(directory, ["remote", "get-url", "--", "origin"]);
    } catch {
      throw new Error("The project has no origin remote; pass repo as PROJECT/repo.");
    }
    const parsed = parseBitbucketRemote(remote, settings.server);
    if (!parsed)
      throw new Error(`The origin remote is not a repository on ${settings.server}; pass repo as PROJECT/repo.`);
    owner = parsed.owner;
    slug = parsed.slug;
  }
  let branch = typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : undefined;
  let commit;
  const commitArg = typeof args.commit === "string" && args.commit.trim() ? args.commit.trim() : undefined;
  if (commitArg) {
    commit = directory ? await git(directory, ["rev-parse", "--verify", `${commitArg}^{commit}`]).catch(() => commitArg) : commitArg;
  }
  if (!branch && !commit && directory) {
    branch = await git(directory, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => {
      return;
    });
    if (!branch)
      commit = await git(directory, ["rev-parse", "HEAD"]).catch(() => {
        return;
      });
  }
  return { owner, slug, ...branch ? { branch } : {}, ...commit ? { commit } : {} };
};
var resolveBranchCommit = async (ctx, server, workspace, branch, directory, git) => {
  if (directory) {
    const local = await git(directory, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]).catch(() => {
      return;
    });
    if (local)
      return local;
  }
  const page = pageOf(await ctx.api.json("GET", `${restPrefix(workspace.owner, workspace.slug)}/branches`, {
    query: { filterText: branch, limit: "50" },
    accept: "application/json"
  }), "branch page");
  const found = page.values.find((entry) => entry.displayId === branch || entry.id === branch || entry.id === `refs/heads/${branch}`);
  if (typeof found?.latestCommit !== "string" || !found.latestCommit)
    throw new Error(`Branch "${branch}" was not found on ${server}.`);
  return found.latestCommit;
};
var readStatuses = async (ctx, commit) => {
  const path = `/rest/build-status/1.0/commits/${encodeURIComponent(commit)}`;
  const statuses = [];
  let start;
  for (let pageIndex = 0;pageIndex < 2; pageIndex += 1) {
    const page = pageOf(await ctx.api.json("GET", path, {
      query: { limit: "100", ...start === undefined ? {} : { start: String(start) } },
      accept: "application/json"
    }), "build status page");
    statuses.push(...page.values);
    if (page.isLastPage || page.nextPageStart === undefined)
      break;
    start = page.nextPageStart;
  }
  return statuses;
};
var reviewerName = (entry) => entry.user?.displayName || entry.user?.name || entry.user?.slug || String(entry.user?.id ?? "unknown");
var reviewerKey = (entry) => entry.user?.name ?? entry.user?.slug ?? String(entry.user?.id ?? "");
var reviewDecisions = (pr) => recordsOf(pr.reviewers).filter((entry) => entry.status === "APPROVED" || entry.status === "NEEDS_WORK");
var reviewHash = (pr) => {
  const decisions = reviewDecisions(pr).map((entry) => `${reviewerKey(entry)}:${entry.status}`).sort().join("|");
  return createHash("sha256").update(decisions).digest("hex");
};
var commentCursorKey = (cursor) => `${cursor.created}:${cursor.id}`;
var parseCommentCursor = (value) => {
  const match = /^(\d+):(\d+)$/.exec(value);
  if (!match?.[1] || !match[2])
    return null;
  const created = Number(match[1]);
  const id = Number(match[2]);
  if (!Number.isSafeInteger(created) || !Number.isSafeInteger(id))
    return null;
  return { created, id };
};
var isNewerComment = (candidate, baseline) => candidate.created > baseline.created || candidate.created === baseline.created && candidate.id > baseline.id;
var collectComments = (activities) => {
  const entries = [];
  const seen = new Set;
  const visit = (comment, inheritedCreated) => {
    if (!isRecord2(comment) || comment.state === "DELETED")
      return;
    const created = typeof comment.createdDate === "number" && Number.isFinite(comment.createdDate) ? comment.createdDate : inheritedCreated;
    const id = typeof comment.id === "number" && Number.isFinite(comment.id) ? comment.id : 0;
    if (id > 0 && !seen.has(id)) {
      seen.add(id);
      entries.push({ comment, created, id });
    }
    for (const reply of recordsOf(comment.comments))
      visit(reply, created);
  };
  for (const activity of activities) {
    if (activity.action !== "COMMENTED" || !activity.comment)
      continue;
    visit(activity.comment, typeof activity.createdDate === "number" ? activity.createdDate : 0);
  }
  return entries;
};
var commentAuthorName = (comment) => {
  const author = isRecord2(comment.author) ? comment.author : undefined;
  const name = author?.displayName || author?.name || author?.slug || (author?.id ? String(author.id) : "");
  return typeof name === "string" && name ? name : "Someone";
};
var commentSnippet = (comment) => {
  const text = (typeof comment.text === "string" ? comment.text : "").replace(/\s+/g, " ").trim();
  return truncate(text || "(no text)", 240);
};
var reviewSummary = (pr) => {
  const approved = [];
  const changes = [];
  for (const entry of reviewDecisions(pr)) {
    const name = reviewerName(entry);
    if (entry.status === "APPROVED")
      approved.push(name);
    else
      changes.push(name);
  }
  return { approved, changes };
};
var parseState = (value) => {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value))
    return null;
  const raw = value;
  if (typeof raw.server !== "string" || typeof raw.owner !== "string" || typeof raw.slug !== "string" || typeof raw.kind !== "string")
    return null;
  if (raw.kind === "ci") {
    if (typeof raw.commit !== "string" || !raw.commit)
      return null;
    return {
      kind: "ci",
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      commit: raw.commit,
      ...typeof raw.branch === "string" ? { branch: raw.branch } : {},
      ...typeof raw.since === "number" && Number.isFinite(raw.since) && raw.since > 0 ? { since: raw.since } : {}
    };
  }
  if (raw.kind === "review") {
    if (typeof raw.number !== "number" || !Number.isInteger(raw.number) || raw.number <= 0 || typeof raw.baseline !== "string")
      return null;
    return {
      kind: "review",
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      baseline: raw.baseline,
      ...typeof raw.branch === "string" ? { branch: raw.branch } : {}
    };
  }
  if (raw.kind === "merge") {
    if (typeof raw.number !== "number" || !Number.isInteger(raw.number) || raw.number <= 0)
      return null;
    return {
      kind: "merge",
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      ...typeof raw.branch === "string" ? { branch: raw.branch } : {}
    };
  }
  if (raw.kind === "comment") {
    if (typeof raw.number !== "number" || !Number.isInteger(raw.number) || raw.number <= 0 || typeof raw.baseline !== "string" || !parseCommentCursor(raw.baseline))
      return null;
    return {
      kind: "comment",
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      baseline: raw.baseline,
      ...typeof raw.branch === "string" ? { branch: raw.branch } : {}
    };
  }
  return null;
};
var startCi = async (settings, args, directory, forward, git) => {
  const workspace = await resolveWorkspace(settings, args, directory, git);
  const ctx = directContext(settings, forward);
  let commit = workspace.commit;
  if (!commit && workspace.branch)
    commit = await resolveBranchCommit(ctx, settings.server, workspace, workspace.branch, directory, git);
  if (!commit)
    throw new Error("Pass branch or commit, or start the wait from a project session.");
  if (!/^[0-9a-f]{40}$/i.test(commit))
    throw new Error("commit must be a full 40-character hash when no local project session resolves it.");
  commit = commit.toLowerCase();
  const state = {
    kind: "ci",
    server: settings.server,
    owner: workspace.owner,
    slug: workspace.slug,
    commit,
    ...workspace.branch ? { branch: workspace.branch } : {},
    since: Date.now()
  };
  return { ok: true, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
};
var startPr = async (kind, settings, args, directory, forward, git) => {
  const workspace = await resolveWorkspace(settings, args, directory, git);
  const ctx = directContext(settings, forward);
  let number;
  if (Object.hasOwn(args, "number")) {
    if (typeof args.number !== "number" || !Number.isInteger(args.number) || args.number <= 0) {
      throw new Error("number must be a positive integer.");
    }
    number = args.number;
  }
  if (number === undefined) {
    if (!workspace.branch)
      throw new Error("Pass number or branch, or start the wait from a branch with an open pull request.");
    const page = pageOf(await ctx.api.json("GET", `${restPrefix(workspace.owner, workspace.slug)}/pull-requests`, {
      query: { at: `refs/heads/${workspace.branch}`, direction: "OUTGOING", state: "OPEN", limit: "1" },
      accept: "application/json"
    }), "pull request page");
    const found = page.values[0];
    number = typeof found?.id === "number" && Number.isFinite(found.id) ? found.id : undefined;
    if (!number)
      throw new Error(`No open pull request found for branch "${workspace.branch}".`);
  }
  const pr = recordOf(await ctx.api.json("GET", `${restPrefix(workspace.owner, workspace.slug)}/pull-requests/${number}`, { accept: "application/json" }), "pull request answer");
  if (pr.state !== "OPEN")
    throw new Error(`Pull request #${number} is already ${String(pr.state ?? "closed").toLowerCase()}.`);
  const common = {
    server: settings.server,
    owner: workspace.owner,
    slug: workspace.slug,
    number,
    ...workspace.branch ? { branch: workspace.branch } : {}
  };
  let state;
  if (kind === "review") {
    state = { kind: "review", ...common, baseline: reviewHash(pr) };
  } else if (kind === "merge") {
    state = { kind: "merge", ...common };
  } else {
    const activities = await readActivities(ctx, { owner: workspace.owner, name: workspace.slug }, number);
    const cursor = collectComments(activities).reduce((newest, entry) => isNewerComment(entry, newest) ? { created: entry.created, id: entry.id } : newest, { created: 0, id: 0 });
    state = { kind: "comment", ...common, baseline: commentCursorKey(cursor) };
  }
  return { ok: true, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
};
var checkCi = async (settings, state, id, forward) => {
  const ctx = directContext(settings, forward);
  const now = Date.now();
  const since = typeof state.since === "number" && Number.isFinite(state.since) && state.since > 0 ? state.since : now;
  const currentState = { ...state, since };
  const statuses = await readStatuses(ctx, state.commit);
  if (statuses.length === 0) {
    if (now - since > CI_QUIET_LIMIT_MS) {
      return fired(id, `No build status appeared on ${state.owner}/${state.slug}@${state.commit.slice(0, 7)} within ${CI_QUIET_MINUTES} minutes: the repository may have no build statuses for this commit.`);
    }
    return { id, fired: false, state: currentState, label: truncate(`${baseLabel(state)} · no checks yet`, WAIT_LABEL_MAX) };
  }
  const stateOf = (status) => String(status.state ?? "").toUpperCase();
  const pending = statuses.filter((status) => !TERMINAL_CI_STATES.has(stateOf(status)));
  if (pending.length > 0) {
    return { id, fired: false, state: currentState, label: truncate(`${baseLabel(state)} · ${pending.length} pending`, WAIT_LABEL_MAX) };
  }
  const successful = statuses.filter((status) => stateOf(status) === "SUCCESSFUL").length;
  const failed = statuses.filter((status) => stateOf(status) === "FAILED" || stateOf(status) === "ERROR").length;
  const stopped = statuses.filter((status) => stateOf(status) === "STOPPED" || stateOf(status) === "CANCELLED").length;
  const other = statuses.length - successful - failed - stopped;
  const parts = [];
  if (successful > 0)
    parts.push(`${successful} successful`);
  if (failed > 0)
    parts.push(`${failed} failed`);
  if (stopped > 0)
    parts.push(`${stopped} stopped`);
  if (other > 0)
    parts.push(`${other} finished`);
  const names = statuses.map((status) => status.name || status.key || "check").slice(0, 10).join(", ");
  return fired(id, `Bitbucket CI for ${state.owner}/${state.slug}@${state.commit.slice(0, 7)} finished: ${parts.join(", ")} (${names}).`);
};
var checkReview = async (settings, state, id, forward) => {
  const ctx = directContext(settings, forward);
  const pr = recordOf(await ctx.api.json("GET", `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: "application/json" }), "pull request answer");
  const title = typeof pr.title === "string" && pr.title ? ` "${pr.title}"` : "";
  if (pr.state !== "OPEN")
    return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? "closed").toLowerCase()}.`);
  const pull = pr;
  if (reviewHash(pull) === state.baseline)
    return { id, fired: false, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
  const { approved, changes } = reviewSummary(pull);
  const parts = [];
  if (approved.length > 0)
    parts.push(`approved by ${approved.join(", ")}`);
  if (changes.length > 0)
    parts.push(`changes requested by ${changes.join(", ")}`);
  const detail = parts.length > 0 ? parts.join("; ") : "review state changed";
  return fired(id, `Pull request #${state.number}${title}: ${detail}.`);
};
var checkComment = async (settings, state, id, forward) => {
  const ctx = directContext(settings, forward);
  const pr = recordOf(await ctx.api.json("GET", `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: "application/json" }), "pull request answer");
  const title = typeof pr.title === "string" && pr.title ? ` "${pr.title}"` : "";
  if (pr.state !== "OPEN")
    return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? "closed").toLowerCase()}.`);
  const baseline = parseCommentCursor(state.baseline);
  if (!baseline)
    return fired(id, "The Bitbucket wait state could not be read.");
  const activities = await readActivities(ctx, { owner: state.owner, name: state.slug }, state.number);
  const fresh = collectComments(activities).filter((entry) => isNewerComment(entry, baseline));
  if (fresh.length === 0)
    return { id, fired: false, state, label: truncate(`${baseLabel(state)} · no new comments`, WAIT_LABEL_MAX) };
  const latest = fresh.reduce((newest, entry) => isNewerComment(entry, newest) ? entry : newest);
  const count = fresh.length === 1 ? "a new comment" : `${fresh.length} new comments`;
  const snippet = commentSnippet(latest.comment);
  return fired(id, `Pull request #${state.number}${title} has ${count}; latest from ${commentAuthorName(latest.comment)}: "${snippet}".`);
};
var checkMerge = async (settings, state, id, forward) => {
  const ctx = directContext(settings, forward);
  const pr = recordOf(await ctx.api.json("GET", `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: "application/json" }), "pull request answer");
  const title = typeof pr.title === "string" && pr.title ? ` "${pr.title}"` : "";
  if (pr.state !== "OPEN")
    return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? "closed").toLowerCase()}.`);
  const check = recordOf(await ctx.api.json("GET", `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}/merge`, { accept: "application/json" }), "merge check answer");
  const conflicted = check.conflicted === true || check.outcome === "CONFLICTED";
  if (check.canMerge === true && !conflicted) {
    return fired(id, `Pull request #${state.number}${title} is ready to merge${check.outcome ? ` (${check.outcome})` : ""}.`);
  }
  const vetoes = Array.isArray(check.vetoes) ? check.vetoes.filter(isRecord2) : [];
  const reason = vetoes.map((veto) => typeof veto.summaryMessage === "string" ? veto.summaryMessage : "").find(Boolean) ?? (conflicted ? "conflicts" : typeof check.outcome === "string" ? check.outcome : "");
  return {
    id,
    fired: false,
    state,
    label: truncate(`${baseLabel(state)}${reason ? ` · ${reason}` : ""}`, WAIT_LABEL_MAX)
  };
};
var checkOne = async (wait, config, forward) => {
  const state = parseState(wait.state);
  if (!state)
    return fired(wait.id, "The Bitbucket wait state could not be read.");
  const settings = config.read();
  if (!settings)
    return fired(wait.id, "Bitbucket Data Center is not connected; the wait ended.");
  if (settings.server !== state.server)
    return fired(wait.id, "The Bitbucket Data Center server changed; the wait ended.");
  try {
    if (state.kind === "ci")
      return await checkCi(settings, state, wait.id, forward);
    if (state.kind === "review")
      return await checkReview(settings, state, wait.id, forward);
    if (state.kind === "comment")
      return await checkComment(settings, state, wait.id, forward);
    return await checkMerge(settings, state, wait.id, forward);
  } catch (error) {
    const status = error instanceof CallError || error instanceof ForwardError ? error.status : 0;
    if (status === 429)
      return RATE_LIMITED;
    if (status === 401 || status === 403 || status === 404)
      return fired(wait.id, `Bitbucket Data Center: ${messageOf(error)}`);
    return { id: wait.id, fired: false, state, label: truncate(`${baseLabel(state)} · retrying`, WAIT_LABEL_MAX) };
  }
};
var startOne = async (request, options) => {
  const settings = options.config.read();
  if (!settings)
    return fail2("Connect Bitbucket Data Center in Work Status settings before waiting.");
  const { type, args, session } = request.wait;
  try {
    if (type === "ci")
      return await startCi(settings, args, session.directory, options.forward, options.git);
    if (type === "review" || type === "merge" || type === "comment")
      return await startPr(type, settings, args, session.directory, options.forward, options.git);
    return fail2(`Unknown Bitbucket wait "${type}".`);
  } catch (error) {
    return fail2(messageOf(error));
  }
};
var createWaitHandler = (options) => {
  const forward2 = options.forward ?? forward;
  const git = options.git ?? runGit;
  const requestBudgetMs = Math.max(1, options.requestBudgetMs ?? WAIT_BUDGET_MS);
  return async (path, body) => {
    if (path === WAITS_START_PATH) {
      const request = readWaitStartRequest(body);
      if (!request)
        return { status: 400, body: { error: "Not a wait start request." } };
      return withDeadline(requestBudgetMs, async () => ({
        status: 200,
        body: await startOne(request, { config: options.config, forward: forward2, git })
      }));
    }
    if (path === WAITS_CHECK_PATH) {
      const request = readWaitCheckRequest(body);
      if (!request)
        return { status: 400, body: { error: "Not a wait check request." } };
      return withDeadline(requestBudgetMs, async () => {
        const answers = await Promise.all(request.waits.map((wait) => checkOne(wait, options.config, forward2)));
        if (answers.some((answer) => answer === RATE_LIMITED)) {
          return { status: 503, body: { error: "Bitbucket Data Center rate-limited the wait check." } };
        }
        return { status: 200, body: { results: answers } };
      });
    }
    if (path === WAITS_STOP_PATH) {
      if (!readWaitStopRequest(body))
        return { status: 400, body: { error: "Not a wait stop request." } };
      return { status: 200, body: {} };
    }
    return { status: 404, body: { error: "Not found." } };
  };
};

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? "");
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port <= 0 || port > 65535 || token === "") {
  process.stderr.write(`The service needs OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN.
`);
  process.exit(1);
}
var host = createServiceHost({ env: process.env });
var config = createConfigStore();
var readSettings = () => host.readSettings();
var sourceControl = createSourceControlProvider({ readSettings });
var server = createServiceServer({
  token,
  handleSourceControl: sourceControl.handleSourceControl,
  workStatus: createWorkStatusHandler({
    config,
    forward,
    emit: (topic) => host.emit(topic)
  }),
  waits: createWaitHandler({ config, forward }),
  mentions: createMentionsHandler({ config, forward, readSettings })
});
installInstructions(host).catch(() => {});
server.listen(port, "127.0.0.1");
var stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
