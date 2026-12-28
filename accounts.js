import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const passwordOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const sessionLifetime = 7 * 24 * 60 * 60;
const cookieName = "sf_session";

function getCookieToken(request) {
  return request.headers.cookie
    ?.split(";")
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
}

export function createAccounts(dataDir, secureCookies) {
  const accountsDir = path.join(dataDir, "accounts");
  const sessions = new Map();
  const attempts = new Map();
  let attemptsResetAt = 0;
  const files = new Map();
  const identities = new Map();
  function remember(record) {
    identities.set(record.id, { id: record.id, name: record.name, version: record.version || "initial" });
  }
  let accountQueue = Promise.resolve();

  function sessionCookie(token, maxAge) {
    const secure = secureCookies ? "; Secure" : "";
    return `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
  }

  function allowAttempt(address) {
    const now = Date.now();
    if (now >= attemptsResetAt) {
      attempts.clear();
      attemptsResetAt = now + 60_000;
    }
    const count = attempts.get(address) ?? 0;
    if (count >= 12) return false;
    attempts.set(address, count + 1);
    return true;
  }

  function identify(request) {
    const token = getCookieToken(request);
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return session.account;
  }

  function closeSession(request) {
    sessions.delete(getCookieToken(request));
    return sessionCookie("", 0);
  }

  async function readAccount(file) {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  function loginKey(name) {
    return name.toLocaleLowerCase("pt-BR");
  }

  // The filename stays stable across renames, including files created by older versions.
  async function initialize() {
    await fs.mkdir(accountsDir, { recursive: true, mode: 0o700 });
    for (const file of await fs.readdir(accountsDir)) {
      if (!file.endsWith(".json")) continue;
      const location = path.join(accountsDir, file);
      const record = await readAccount(location);
      if (!record?.name) continue;
      const key = loginKey(record.name);
      if (files.has(key)) throw new Error("Há nomes de login duplicados em accounts/.");
      files.set(key, location);
      remember(record);
    }
  }

  async function storeRecord(file, record) {
    const temporaryFile = `${file}.tmp`;
    await fs.writeFile(temporaryFile, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
    await fs.rename(temporaryFile, file);
  }

  function validPassword(password) {
    return typeof password === "string" && password.length >= 8 && password.length <= 128;
  }

  async function credentials(password) {
    const salt = randomBytes(16);
    const hash = await deriveKey(password, salt, 32, passwordOptions);
    return { salt: salt.toString("hex"), hash: hash.toString("hex") };
  }

  async function matchesPassword(record, password) {
    const salt = record ? Buffer.from(record.salt, "hex") : Buffer.alloc(16);
    const hash = await deriveKey(password, salt, 32, passwordOptions);
    return record && timingSafeEqual(hash, Buffer.from(record.hash, "hex"));
  }

  function createSession(request, record) {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(token);
    }
    sessions.delete(getCookieToken(request));
    const account = { id: record.id, name: record.name };
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { account, expiresAt: now + sessionLifetime * 1000 });
    return { account, cookie: sessionCookie(token, sessionLifetime) };
  }

  async function changeProfile(request, payload, name) {
    const account = identify(request);
    if (!account || account.id !== request.headers["x-sf-account"]) {
      return { error: "sign_in_required", status: 401 };
    }
    const currentKey = loginKey(account.name);
    const file = files.get(currentKey);
    const record = file && await readAccount(file);
    if (record?.id !== account.id || !(await matchesPassword(record, payload.password))) {
      return { error: "incorrect_credentials", status: 403 };
    }
    const nextKey = loginKey(name);
    if (nextKey !== currentKey && files.has(nextKey)) return { error: "name_in_use", status: 409 };
    const changes = payload.newPassword === undefined ? {} : await credentials(payload.newPassword);
    const updated = { ...record, name, ...changes };
    if (payload.newPassword !== undefined) updated.version = randomUUID();
    await storeRecord(file, updated);
    remember(updated);
    files.delete(currentKey);
    files.set(nextKey, file);
    for (const [token, session] of sessions) {
      if (session.account.id === account.id) sessions.delete(token);
    }
    return createSession(request, updated);
  }

  async function processAccount(request, payload) {
    const name = typeof payload?.name === "string" ? payload.name.trim().normalize("NFKC") : "";
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,39}$/u.test(name) || !validPassword(payload.password)) {
      return { error: "invalid_credentials", status: 400 };
    }
    if (request.method === "PATCH") {
      if (payload.newPassword !== undefined && !validPassword(payload.newPassword)) {
        return { error: "invalid_credentials", status: 400 };
      }
      return changeProfile(request, payload, name);
    }

    const key = loginKey(name);
    const file = files.get(key);
    if (payload.mode === "register") {
      if (file) return { error: "name_in_use", status: 409 };
      const record = { id: randomUUID(), name, ...await credentials(payload.password) };
      const location = path.join(accountsDir, `${record.id}.json`);
      await storeRecord(location, record);
      files.set(key, location);
      remember(record);
      return createSession(request, record);
    }
    if (payload.mode !== "login") return { error: "invalid_credentials", status: 400 };
    const record = file && await readAccount(file);
    if (!(await matchesPassword(record, payload.password))) {
      return { error: "incorrect_credentials", status: 401 };
    }
    return createSession(request, record);
  }

  async function authenticate(request, payload) {
    if (!allowAttempt(request.socket.remoteAddress)) return { error: "too_many_attempts", status: 429 };
    // Serialize updates and sign-ins to avoid accepting stale credentials during a change.
    const result = accountQueue.then(() => processAccount(request, payload));
    accountQueue = result.catch(() => {});
    return result;
  }

  return { initialize, identify, authenticate, closeSession, identity: id => identities.get(id) };
}
