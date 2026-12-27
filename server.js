import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAccounts } from "./accounts.js";

const host = process.env.SF_HOST || "127.0.0.1";
const port = Number(process.env.SF_PORT || 4173);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, "dist");
const saveDir = path.resolve(process.env.SF_DATA_DIR || path.join(__dirname, "dados"));
if (saveDir === distDir || saveDir.startsWith(distDir + path.sep)) {
  throw new Error("A pasta dos dados precisa ficar fora de dist/.");
}
const accounts = createAccounts(saveDir, process.env.SF_SECURE_COOKIES === "1");
let stateWriteQueue = Promise.resolve();

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function sendJson(response, statusCode, payload, headers = {}) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, statusCode, message) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
  });
  response.end(message);
}

async function readRequestBody(request, maxBytes = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new Error("payload_too_large");
    }
    chunks.push(chunk);
  }

  const body = Buffer.concat(chunks).toString("utf8");
  return body ? JSON.parse(body) : {};
}

function hasJsonBody(request) {
  return request.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "application/json";
}

async function handleSessionRequest(request, response) {
  if (request.method === "GET") {
    sendJson(response, 200, { account: accounts.identify(request) });
    return;
  }

  if (request.method === "DELETE") {
    const account = accounts.identify(request);
    if (!account || account.id !== request.headers["x-sf-account"]) {
      sendJson(response, 401, { error: "sign_in_required" });
      return;
    }
    sendJson(response, 200, { account: null }, { "Set-Cookie": accounts.closeSession(request) });
    return;
  }

  if (request.method !== "POST") {
    sendText(response, 405, "Method Not Allowed");
    return;
  }

  if (!hasJsonBody(request)) {
    sendJson(response, 415, { error: "unsupported_content_type" });
    return;
  }

  let payload;
  try {
    payload = await readRequestBody(request, 4096);
  } catch (error) {
    const status = error?.message === "payload_too_large" ? 413 : 400;
    sendJson(response, status, { error: "invalid_credentials" });
    return;
  }

  try {
    const result = await accounts.authenticate(request, payload);
    if (result.error) {
      sendJson(response, result.status, { error: result.error });
      return;
    }
    sendJson(response, 200, { account: result.account }, { "Set-Cookie": result.cookie });
  } catch {
    sendJson(response, 500, { error: "account_unavailable" });
  }
}

function getStaticPath(urlPathname) {
  const pathname = urlPathname === "/" ? "/index.html" : urlPathname;
  const resolvedPath = path.resolve(distDir, `.${pathname}`);
  if (!resolvedPath.startsWith(`${distDir}${path.sep}`)) {
    return null;
  }
  return resolvedPath;
}

function stateRevision(raw) {
  return `"${createHash("sha256").update(raw).digest("hex")}"`;
}

async function readStoredState(stateFile) {
  try {
    const raw = await fs.readFile(stateFile, "utf8");
    return { state: JSON.parse(raw), revision: stateRevision(raw) };
  } catch (error) {
    if (error?.code === "ENOENT") return { state: null, revision: '"empty"' };
    throw error;
  }
}

function writeStoredState(stateFile, nextState, expectedRevision) {
  const write = stateWriteQueue.then(async () => {
    if (expectedRevision !== undefined) {
      const { revision } = await readStoredState(stateFile);
      if (expectedRevision !== revision) return null;
    }

    await fs.mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    const raw = JSON.stringify(nextState, null, 2);
    const tempFile = `${stateFile}.tmp`;
    await fs.writeFile(tempFile, raw, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tempFile, stateFile);
    return stateRevision(raw);
  });
  stateWriteQueue = write.catch(() => {});
  return write;
}

async function handleStateRequest(request, response) {
  const account = accounts.identify(request);
  if (!account || account.id !== request.headers["x-sf-account"]) {
    sendJson(response, 401, { error: "sign_in_required" });
    return;
  }
  const stateFile = path.join(saveDir, "users", account.id, "data.json");

  if (request.method === "GET") {
    try {
      const { state, revision } = await readStoredState(stateFile);
      sendJson(response, 200, { state }, { ETag: revision });
    } catch {
      sendJson(response, 500, { error: "state_read_failed" });
    }
    return;
  }

  if (request.method === "POST") {
    if (!hasJsonBody(request)) {
      sendJson(response, 415, { error: "unsupported_content_type" });
      return;
    }

    try {
      const payload = await readRequestBody(request);
      const nextState = Object.hasOwn(payload ?? {}, "state") ? payload.state : payload;

      if (!nextState || typeof nextState !== "object" || Array.isArray(nextState)) {
        sendJson(response, 400, { error: "invalid_state" });
        return;
      }

      if (!request.headers["if-match"]) {
        sendJson(response, 428, { error: "revision_required" });
        return;
      }
      const revision = await writeStoredState(stateFile, nextState, request.headers["if-match"]);
      if (revision === null) {
        sendJson(response, 412, { error: "stale_state" });
        return;
      }
      sendJson(response, 200, {
        ok: true,
        savedAt: new Date().toISOString(),
      }, { ETag: revision });
    } catch (error) {
      if (error?.message === "payload_too_large") {
        sendJson(response, 413, { error: "payload_too_large" });
        return;
      }
      if (error instanceof SyntaxError) {
        sendJson(response, 400, { error: "invalid_json" });
        return;
      }
      sendJson(response, 500, { error: "state_write_failed" });
    }
    return;
  }

  sendText(response, 405, "Method Not Allowed");
}

async function handleStaticRequest(pathname, response) {
  const filePath = getStaticPath(pathname);

  if (!filePath) {
    sendText(response, 403, "Forbidden");
    return;
  }

  try {
    const file = await fs.readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      "Content-Type": contentTypes[extension] || "application/octet-stream",
      "Cache-Control": extension === ".html" ? "no-cache" : "public, max-age=3600",
    });
    response.end(file);
  } catch (error) {
    if (error?.code === "ENOENT" && !path.extname(filePath)) {
      const fallback = path.join(distDir, "index.html");
      try {
        const file = await fs.readFile(fallback);
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        response.end(file);
        return;
      } catch {}
    }

    sendText(response, 404, "Not Found");
  }
}

const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const requestUrl = URL.parse(request.url, "http://localhost");
  if (!requestUrl) {
    sendText(response, 400, "Bad Request");
    return;
  }

  if (requestUrl.pathname === "/api/session") {
    await handleSessionRequest(request, response);
    return;
  }

  if (requestUrl.pathname === "/api/state") {
    await handleStateRequest(request, response);
    return;
  }

  await handleStaticRequest(requestUrl.pathname, response);
});

await fs.mkdir(saveDir, { recursive: true, mode: 0o700 });
await accounts.initialize();

server.listen(port, host, () => {
  console.log(`SF Sistema Financeiro rodando em http://${host}:${server.address().port}`);
  console.log(`Dados privados em ${saveDir}`);
});
