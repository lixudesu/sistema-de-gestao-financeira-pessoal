import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { InvalidClientMetadataError, InvalidGrantError, InvalidRequestError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { digest } from "./store.js";

export const scopes = ["read", "create", "update", "manage", "delete", "export"];
const secret = () => randomBytes(32).toString("base64url");
const minute = 60_000;
const month = 30 * 24 * 60 * minute;
const callbacks = new Set((process.env.SF_MCP_CALLBACKS || "").split(",").map(s => s.trim()).filter(Boolean));

function allowedCallback(uri) {
  const url = new URL(uri);
  if (url.username || url.password || url.hash) return false;
  if (url.protocol === "https:") return callbacks.has(uri);
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

export function createAccess(root, accounts, resource) {
  const file = path.join(root, "mcp-access.json");
  let data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { clients: [], grants: [], enabled: [] };
  const pending = new Map();
  const codes = new Map();
  const activity = new Map();

  // Write only on credential changes. A failed rename never publishes partial permissions.
  function commit(changes) {
    const next = { ...data, ...changes };
    next.grants = next.grants.map(g => ({ ...g, ...activity.get(g.id) }));
    mkdirSync(root, { recursive: true, mode: 0o700 });
    writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    renameSync(file + ".tmp", file);
    data = next;
    const ids = new Set(next.grants.map(g => g.id));
    for (const id of activity.keys()) if (!ids.has(id)) activity.delete(id);
  }

  function active(g) {
    return g && g.audience === resource && g.until > Date.now() && data.enabled.includes(g.owner)
      && accounts.identity(g.owner)?.version === g.version;
  }

  function find(id) {
    return data.grants.find(g => g.id === id && active(g));
  }

  function checkResource(url) {
    if (url && url.href !== resource) throw new InvalidRequestError("Recurso incompatível.");
  }

  function permissions(requested, allowed = scopes) {
    if (!Array.isArray(requested) || !requested.includes("read") || !requested.every(s => allowed.includes(s))) {
      throw new InvalidRequestError("Permissões inválidas.");
    }
    return [...new Set(requested)];
  }

  function newGrant(owner, name, requested, direct, client) {
    if (!data.enabled.includes(owner)) throw new InvalidRequestError("Ative a integração no SF.");
    const version = accounts.identity(owner).version;
    const rights = permissions(requested);
    return { id: randomUUID(), owner, name, version, client, rights, audience: resource,
      direct: direct === true && rights.includes("create"), until: Date.now() + month };
  }

  function issue(grant) {
    if (!active(grant)) throw new InvalidGrantError("Conexão expirada.");
    const access = secret();
    const refresh = grant.client ? secret() : undefined;
    const expires = Math.min(grant.until, Date.now() + (grant.client ? 15 * minute : month));
    const updated = { ...grant, access: digest(access), refresh: refresh && digest(refresh), expires };
    const grants = data.grants.filter(g => active(g) && g.id !== grant.id);
    if (grants.filter(g => g.owner === grant.owner).length >= 30) throw new InvalidRequestError("Limite de conexões.");
    commit({ grants: [...grants, updated] });
    return { access_token: access, token_type: "Bearer", refresh_token: refresh,
      expires_in: Math.floor((expires - Date.now()) / 1000), scope: grant.rights.join(" ") };
  }

  function revoke(id) {
    commit({ grants: data.grants.filter(g => g.id !== id) });
    activity.delete(id);
  }

  function requestFor(ticket) {
    const req = pending.get(ticket);
    if (!req || req.until <= Date.now()) throw new InvalidRequestError("Pedido expirado. Reconecte o cliente.");
    return req;
  }

  function consent(owner, body) {
    const req = requestFor(body.ticket);
    const redirect = new URL(req.redirectUri);
    if (req.state) redirect.searchParams.set("state", req.state);
    if (body.allow === true) {
      const rights = permissions(body.rights, req.allowed);
      const grant = newGrant(owner, req.name, rights, body.direct, req.client);
      const code = secret();
      codes.set(code, { ...req, grant, until: Date.now() + minute });
      redirect.searchParams.set("code", code);
    } else redirect.searchParams.set("error", "access_denied");
    pending.delete(body.ticket);
    return { redirect: redirect.href };
  }

  function checkCode(client, code) {
    const auth = codes.get(code);
    if (!auth || auth.client !== client.client_id || auth.until <= Date.now()) throw new InvalidGrantError("Código inválido.");
    return auth;
  }

  const provider = {
    clientsStore: {
      getClient: async id => data.clients.find(c => c.client_id === id),
      async registerClient(client) {
        if (data.clients.length >= 500 || client.redirect_uris.length > 10 ||
            !client.redirect_uris.every(allowedCallback) || JSON.stringify(client).length > 8192) {
          throw new InvalidClientMetadataError("Verifique os endereços de retorno autorizados.");
        }
        commit({ clients: [...data.clients, client] });
        return client;
      },
    },
    async authorize(client, params, res) {
      checkResource(params.resource);
      if (!client.redirect_uris.includes(params.redirectUri) || !allowedCallback(params.redirectUri)) {
        throw new InvalidRequestError("Retorno inválido.");
      }
      for (const map of [pending, codes]) {
        for (const [key, value] of map) if (value.until <= Date.now()) map.delete(key);
      }
      const ticket = secret();
      const allowed = params.scopes?.length ? permissions(params.scopes) : scopes;
      if (pending.size >= 500) throw new InvalidRequestError("Aguarde os pedidos anteriores expirarem.");
      pending.set(ticket, { ...params, name: (client.client_name || "Cliente MCP").slice(0, 80),
        allowed, client: client.client_id, until: Date.now() + 5 * minute });
      res.redirect("/#mcp=" + ticket);
    },
    async challengeForAuthorizationCode(client, code) {
      return checkCode(client, code).codeChallenge;
    },
    async exchangeAuthorizationCode(client, code, verifier, redirectUri, url) {
      checkResource(url);
      const auth = checkCode(client, code);
      codes.delete(code);
      if (redirectUri !== auth.redirectUri) throw new InvalidGrantError("Retorno incompatível.");
      return issue(auth.grant);
    },
    async exchangeRefreshToken(client, token, requested, url) {
      checkResource(url);
      const hash = digest(token);
      const grant = data.grants.find(g => g.refresh === hash && g.client === client.client_id);
      if (!active(grant)) throw new InvalidGrantError("Reconecte o cliente.");
      const rights = requested?.length ? permissions(requested, grant.rights) : grant.rights;
      return issue({ ...grant, rights });
    },
    async revokeToken(client, { token }) {
      const hash = digest(token);
      const g = data.grants.find(g => g.client === client.client_id && (g.refresh === hash || g.access === hash));
      if (g) revoke(g.id);
    },
  };

  function manage(owner, body) {
    if (body.action === "enable") {
      const enabled = data.enabled.filter(id => id !== owner);
      if (body.enabled === true) enabled.push(owner);
      else {
        for (const [code, auth] of codes) if (auth.grant.owner === owner) codes.delete(code);
      }
      commit({ enabled, grants: data.grants.filter(g => g.owner !== owner || body.enabled === true) });
    } else if (body.action === "consent") return consent(owner, body);
    else if (body.action === "token") {
      const name = String(body.name || "").trim().slice(0, 80);
      if (!name) throw new InvalidRequestError("Informe o nome da conexão.");
      return { token: issue(newGrant(owner, name, body.rights, body.direct, null)).access_token };
    } else if (body.action === "revoke" || body.action === "reduce") {
      const grant = find(body.id);
      if (grant?.owner !== owner) throw new InvalidRequestError("Conexão indisponível.");
      if (body.action === "revoke") revoke(grant.id);
      else {
        const rights = permissions(body.rights, grant.rights);
        const direct = grant.direct && body.direct === true && rights.includes("create");
        commit({ grants: data.grants.map(g => g.id === grant.id ? { ...g, rights, direct } : g) });
      }
    } else throw new InvalidRequestError("Ação inválida.");
    return {};
  }

  return {
    provider, manage, find,
    current(grant) {
      const now = find(grant.id);
      return now && now.expires > Date.now() && now.access === grant.access &&
        now.direct === grant.direct && grant.rights.every(right => now.rights.includes(right));
    },
    confirmed(id) {
      const entry = activity.get(id);
      if (entry) entry.confirmed = true;
    },
    verify(token) {
      const hash = digest(token);
      const grant = data.grants.find(g => g.access === hash && g.expires > Date.now() && active(g));
      if (grant) activity.set(grant.id, { last: Date.now(), confirmed: grant.confirmed || activity.get(grant.id)?.confirmed });
      return grant;
    },
    status(owner, ticket) {
      const req = ticket ? requestFor(ticket) : null;
      return {
        url: resource, enabled: data.enabled.includes(owner),
        request: req && { name: req.name, callback: req.redirectUri, allowed: req.allowed },
        grants: data.grants.filter(g => g.owner === owner && active(g)).map(g => ({
          id: g.id, name: g.name, until: g.until, rights: g.rights, direct: g.direct,
          last: activity.get(g.id)?.last || g.last, confirmed: activity.get(g.id)?.confirmed || g.confirmed, type: g.client ? "OAuth" : "Token",
        })),
      };
    },
  };
}
