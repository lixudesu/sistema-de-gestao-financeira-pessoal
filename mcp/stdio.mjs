// Optional one-profile bridge for SF's stateless JSON transport. Requires only Node 24.
import { createInterface } from "node:readline";
import { once } from "node:events";

const { SF_MCP_URL, SF_MCP_TOKEN, SF_MCP_ACCOUNT_ID } = process.env;
const check = process.argv.includes("--check");
const endpoint = URL.parse(SF_MCP_URL || "");
const local = ["localhost", "127.0.0.1"].includes(endpoint?.hostname);
if (!endpoint || endpoint.pathname !== "/mcp" || endpoint.search || endpoint.hash || endpoint.username || endpoint.password ||
    !(endpoint.protocol === "https:" || (local && endpoint.protocol === "http:")) ||
    !/^[\w-]{43}$/.test(SF_MCP_TOKEN || "") || !SF_MCP_ACCOUNT_ID) {
  console.error("Configure SF_MCP_URL, SF_MCP_TOKEN e SF_MCP_ACCOUNT_ID para este perfil.");
  process.exit(1);
}

const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
  Authorization: "Bearer " + SF_MCP_TOKEN };
async function send(message) {
  const response = await fetch(endpoint, {
    method: "POST", headers, redirect: "error", body: JSON.stringify(message), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("SF indisponível ou acesso negado.");
  if (response.status === 202) return;
  const reply = await response.json();
  if (reply.id !== message.id || reply.jsonrpc !== "2.0") throw Error("Resposta inválida.");
  return reply;
}

async function identify() {
  const reply = await send({ jsonrpc: "2.0", method: "tools/call", id: "sf-profile",
    params: { name: "minha_conta", arguments: {} } });
  if (!reply?.result || reply.result.isError) throw Error("Identidade indisponível.");
  const profile = JSON.parse(reply.result.content[0].text);
  if (profile.id !== SF_MCP_ACCOUNT_ID) throw Error("Conta divergente.");
}

let ready = false;
async function forward(message) {
  if (message.method === "initialize") {
    ready = false;
    const reply = await send(message);
    if (reply?.result) headers["MCP-Protocol-Version"] = reply.result.protocolVersion;
    return reply;
  }
  if (message.method === "notifications/initialized" && headers["MCP-Protocol-Version"]) {
    await send(message);
    await identify();
    ready = true;
    return;
  }
  if (message.id == null) return;
  if (!ready || !["tools/list", "tools/call", "ping"].includes(message.method)) throw Error("Perfil indisponível.");
  return send(message);
}

if (check) {
  try {
    await forward({ jsonrpc: "2.0", method: "initialize", id: 1, params: { protocolVersion: "2025-11-25",
      capabilities: {}, clientInfo: { name: "sf-check", version: "1" } } });
    await forward({ jsonrpc: "2.0", method: "notifications/initialized" });
    const list = await forward({ jsonrpc: "2.0", method: "tools/list", id: 2 });
    console.log("Conta confirmada. Ferramentas disponíveis: " + list.result.tools.map(t => t.name).join(", "));
  } catch {
    console.error("Falha na conexão. Confira o endereço, o certificado, o token e a conta esperada.");
    process.exitCode = 1;
  }
} else {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let message, reply;
    try {
      message = JSON.parse(line);
      reply = await forward(message);
    } catch {
      if (message?.id == null) continue;
      reply = { jsonrpc: "2.0", id: message.id, error: { code: -32000,
        message: "SF indisponível. Confira a conexão e o perfil antes de repetir com a mesma chave." } };
    }
    if (reply && !process.stdout.write(JSON.stringify(reply) + "\n")) await once(process.stdout, "drain");
  }
}
