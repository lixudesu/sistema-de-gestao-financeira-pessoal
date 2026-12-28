import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const password = randomBytes(16).toString("hex");
const json = { "Content-Type": "application/json" };
const all = ["read","create","update","manage","delete","export"];

async function fixture(t) {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(resolve(".tmp/sf-test-"));
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const base = "http://127.0.0.1:" + port;
  let proc;
  async function stop() {
    if (proc.exitCode == null && !proc.signalCode) {
      proc.kill();
      await once(proc, "exit");
    }
  }
  async function start() {
    proc = spawn(process.execPath, ["server.js"], { stdio: ["ignore","pipe","inherit"],
      env: { ...process.env, SF_HOST: "127.0.0.1", SF_DATA_DIR: dir, SF_PORT: String(port),
        SF_SECURE_COOKIES: "0", SF_MCP_ORIGIN: base, SF_MCP_CALLBACKS: "" } });
    await Promise.race([once(proc.stdout, "data"), once(proc, "exit").then(() => { throw Error("Servidor encerrado."); })]);
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await start();
  async function user(name, mode = "register") {
    const login = await fetch(base + "/api/session", { method: "POST", headers: json, body: JSON.stringify({ name, password, mode }) });
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const headers = { ...json, Cookie: login.headers.get("set-cookie").split(";")[0], "X-SF-Account": account.id };
    const request = (body, path = "/api/mcp", options = {}) => fetch(base + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body), headers, ...options });
    async function api(body, path, options) {
      const res = await request(body, path, options);
      assert.equal(res.status, 200, path);
      return res.json();
    }
    return { account, headers, request, api };
  }
  const verify = token => fetch(base + "/mcp", { method: "POST", headers: { Authorization: "Bearer " + token } });
  async function connect(token) {
    const c = new Client({ name: "sf-test", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + token } } }));
    t.after(() => c.close());
    const call = async (name, args = {}) => {
      const { content, isError } = await c.callTool({ name, arguments: args });
      if (isError) throw Error(content[0].text);
      return JSON.parse(content[0].text);
    };
    return { call, list: async () => (await c.listTools()).tools };
  }
  return { base, dir, user, connect, verify, restart: async () => { await stop(); await start(); } };
}

test("Contas isoladas, aprovação, reenvio, exportação, revisão, revogação e reinício", async t => {
  const { base, dir, user, connect, verify, restart } = await fixture(t);
  const a = await user("Alice");
  const b = await user("Bruno");
  const tokenBody = { action: "token", name: "Perfil A", rights: all };
  assert.equal((await a.api()).enabled, false);
  assert.equal((await a.request(tokenBody)).status, 400);
  for (const u of [a,b]) await u.api({ action: "enable", enabled: true });
  const { token } = await a.api(tokenBody);
  assert.ok(!(await readFile(dir + "/mcp-access.json", "utf8")).includes(token));
  const admin = await connect(token);
  const reader = await connect((await b.api({ ...tokenBody, rights: ["read"] })).token);
  assert.equal((await reader.list()).length, 3);
  assert.equal((await reader.call("minha_conta")).id, b.account.id);
  assert.equal((await admin.call("minha_conta")).id, a.account.id);
  const list = await admin.list();
  const catalog = await admin.call("catalogo");
  assert.equal(list.length, 5);
  assert.equal(catalog.length, 33);
  const schemas = [];
  for (const [nome] of catalog) schemas.push((await admin.call("catalogo", { nome })).parametros);
  t.diagnostic("Bytes de ferramentas MCP / esquemas completos de parâmetros = " +
    Buffer.byteLength(JSON.stringify(list)) + " / " + Buffer.byteLength(JSON.stringify(schemas)));
  await assert.rejects(reader.call("catalogo", { nome: "criar_gasto" }));
  const data = "2026-06-08", mes = "2026-06";
  const summary = { operacao: "resumo", parametros: { mes } };
  await assert.rejects(admin.call("consultar", { ...summary, parametros: { mes, owner: b.account.id } }));
  const expense = { operacao: "criar_gasto", parametros: { data, nome: "=Mercado", centavos: 4290, pago: true } };
  const income = { operacao: "registrar_extra", parametros: { data, nome: "Freelance", centavos: 15000 } };
  const batch = { chave: "junho-01", acoes: [expense, income] };
  const pending = await admin.call("solicitar", batch);
  assert.equal(pending.estado, "pendente");
  assert.equal((await b.api()).waiting.length, 0);
  const decision = { action: "decide", id: pending.id, allow: true };
  assert.equal((await b.request(decision)).status, 400);
  assert.equal((await b.request(decision, undefined, { headers: { ...b.headers, "X-SF-Account": a.account.id } })).status, 401);
  assert.equal((await a.api(decision)).estado, "concluido");
  assert.equal((await a.request(decision)).status, 400);
  assert.equal((await admin.call("recibo", { id: pending.id })).estado, "concluido");
  const mixed = await admin.call("consultar", { ...summary, tambem: [
    { operacao: "lancamentos", parametros: { mes } }, { operacao: "resultado", parametros: { mes } }] });
  assert.equal(mixed.saldo, 10710);
  assert.equal(mixed.tambem[0].total, 2);
  assert.equal(mixed.tambem[1].saldo, 10710);
  assert.equal((await a.api()).grants[0].confirmed, true);
  await assert.rejects(admin.call("consultar", { ...summary, tambem: [expense] }));
  assert.equal((await reader.call("consultar", summary)).saldo, 0);
  assert.equal((await admin.call("solicitar", batch)).id, pending.id);
  await assert.rejects(admin.call("solicitar", { ...batch, acoes: [expense] }));
  const { state } = await a.api(null, "/api/state");
  assert.equal(state._sfMcp, undefined);
  const file = await admin.call("solicitar", { chave: "arquivo1", acoes: [
    { operacao: "exportar", parametros: { mes, formato: "csv" } }] });
  const download = "/api/mcp/download?id=" + file.id;
  assert.equal((await a.request(null, download)).status, 400);
  await a.api({ ...decision, id: file.id });
  assert.equal((await b.request(null, download)).status, 400);
  assert.match(await (await a.request(null, download)).text(), /'=Mercado/);
  const stale = await admin.call("solicitar", { ...batch, chave: "junho-02" });
  const direct = await connect((await a.api({ ...tokenBody, direct: true })).token);
  const solo = { chave: "junho-03", acoes: [expense] };
  const receipts = await Promise.all([direct.call("solicitar", solo), direct.call("solicitar", solo)]);
  assert.equal(receipts[0].estado, "concluido");
  assert.equal(receipts[0].id, receipts[1].id);
  assert.equal((await a.request({ ...decision, id: stale.id })).status, 400);
  assert.equal((await a.request(null, download)).status, 400);
  assert.equal((await admin.call("consultar", summary)).saldo, 6420);
  assert.equal((await a.request({ state }, "/api/state", { headers: { ...a.headers, "If-Match": '"empty"' } })).status, 412);
  assert.equal((await fetch(base + "/mcp", { method: "POST", headers: { Origin: "https://other.invalid" } })).status, 403);
  await restart();
  const resumed = await connect(token);
  assert.equal((await resumed.call("solicitar", batch)).id, pending.id);
  const owner = await user("Alice", "login");
  const id = (await owner.api()).grants[0].id;
  const blocked = await resumed.call("solicitar", { ...batch, chave: "junho-04" });
  await owner.api({ action: "reduce", id, rights: ["read"] });
  assert.equal((await resumed.list()).length, 3);
  assert.equal((await owner.request({ ...decision, id: blocked.id })).status, 400);
  await owner.api({ action: "revoke", id });
  assert.equal((await verify(token)).status, 401);
  const other = (await owner.api(tokenBody)).token;
  await owner.api({ name: "Alice", password, newPassword: password + "x" }, "/api/session", { method: "PATCH" });
  assert.equal((await verify(other)).status, 401);
});

test("OAuth público com PKCE, recurso, renovação e revogação", async t => {
  const { base, user, connect, verify } = await fixture(t);
  const u = await user("Carol");
  await u.api({ action: "enable", enabled: true });
  const resource = base + "/mcp";
  assert.equal((await (await fetch(base + "/.well-known/oauth-protected-resource/mcp")).json()).resource, resource);
  const redirect_uri = "http://127.0.0.1:5678/callback";
  const register = uri => fetch(base + "/register", { method: "POST", headers: json, body: JSON.stringify({
    client_name: "Cliente local", redirect_uris: [uri], token_endpoint_auth_method: "none",
    grant_types: ["authorization_code","refresh_token"], response_types: ["code"] }) });
  assert.equal((await register("https://other.invalid/callback")).status, 400);
  const registration = await register(redirect_uri);
  assert.equal(registration.status, 201);
  const { client_id } = await registration.json();
  const code_verifier = randomBytes(48).toString("base64url");
  const code_challenge = createHash("sha256").update(code_verifier).digest("base64url");
  const auth = await fetch(base + "/authorize?" + new URLSearchParams({ client_id, redirect_uri, resource,
    response_type: "code", code_challenge_method: "S256", code_challenge, state: "opaco", scope: "read create" }), { redirect: "manual" });
  assert.equal(auth.status, 302);
  const ticket = auth.headers.get("location").split("#mcp=")[1];
  assert.deepEqual((await u.api(null, "/api/mcp?ticket=" + ticket)).request.allowed, ["read","create"]);
  const consent = { action: "consent", ticket, allow: true, rights: ["read"] };
  assert.equal((await u.request({ ...consent, rights: all })).status, 400);
  const { redirect } = await u.api(consent);
  const callback = new URL(redirect);
  assert.equal(callback.searchParams.get("state"), "opaco");
  const exchange = (data, path = "/token") => fetch(base + path, { method: "POST",
    body: new URLSearchParams({ client_id, ...data }) });
  const payload = { code: callback.searchParams.get("code"), code_verifier, redirect_uri, resource, grant_type: "authorization_code" };
  assert.equal((await exchange({ ...payload, code_verifier: "x".repeat(64) })).status, 400);
  const tokens = await exchange(payload);
  assert.equal(tokens.status, 200);
  const { access_token, refresh_token } = await tokens.json();
  assert.equal((await exchange(payload)).status, 400);
  assert.equal((await (await connect(access_token)).list()).length, 3);
  const refresh = { grant_type: "refresh_token", refresh_token, resource };
  assert.equal((await exchange({ ...refresh, resource: base + "/outro" })).status, 400);
  const next = await exchange(refresh);
  assert.equal(next.status, 200);
  const updated = await next.json();
  assert.equal((await exchange(refresh)).status, 400);
  assert.equal((await verify(access_token)).status, 401);
  assert.equal((await exchange({ token: updated.refresh_token }, "/revoke")).status, 200);
  assert.equal((await verify(updated.access_token)).status, 401);
});


test("Adaptador local bloqueia a credencial de outro perfil", async t => {
  const { base, user } = await fixture(t);
  const u = await user("Perfil");
  await u.api({ action: "enable", enabled: true });
  const { token } = await u.api({ action: "token", name: "Assistente", rights: ["read"] });
  async function open(owner) {
    const client = new Client({ name: "teste", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["mcp/stdio.mjs"],
      env: { SF_MCP_URL: base + "/mcp", SF_MCP_TOKEN: token, SF_MCP_ACCOUNT_ID: owner } }));
    t.after(() => client.close());
    return client;
  }
  const good = await open(u.account.id);
  assert.equal((await good.listTools()).tools.length, 3);
  const bad = await open("outra-pessoa");
  await assert.rejects(bad.listTools());
});
