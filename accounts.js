import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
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
  let registrationQueue = Promise.resolve();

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

  function register(file, account) {
    const write = registrationQueue.then(async () => {
      if (await readAccount(file)) return false;
      const temporaryFile = `${file}.tmp`;
      await fs.writeFile(temporaryFile, JSON.stringify(account), { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporaryFile, file);
      return true;
    });
    registrationQueue = write.catch(() => {});
    return write;
  }

  async function authenticate(request, payload) {
    if (!allowAttempt(request.socket.remoteAddress)) return { error: "too_many_attempts", status: 429 };

    const name = typeof payload?.name === "string" ? payload.name.trim().normalize("NFKC") : "";
    const password = payload?.password;
    const mode = payload?.mode;
    if (mode !== "login" && mode !== "register") return { error: "invalid_credentials", status: 400 };
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,39}$/u.test(name)
        || typeof password !== "string" || password.length < 8 || password.length > 128) {
      return { error: "invalid_credentials", status: 400 };
    }

    const key = createHash("sha256").update(name.toLocaleLowerCase("pt-BR")).digest("hex");
    const file = path.join(accountsDir, `${key}.json`);
    let record = await readAccount(file);

    if (mode === "register") {
      if (record) return { error: "name_in_use", status: 409 };
      const salt = randomBytes(16).toString("hex");
      const hash = await deriveKey(password, Buffer.from(salt, "hex"), 32, passwordOptions);
      record = { id: randomUUID(), name, salt, hash: hash.toString("hex") };
      if (!(await register(file, record))) return { error: "name_in_use", status: 409 };
    } else {
      const salt = record ? Buffer.from(record.salt, "hex") : Buffer.alloc(16);
      const hash = await deriveKey(password, salt, 32, passwordOptions);
      if (!record || !timingSafeEqual(hash, Buffer.from(record.hash, "hex"))) {
        return { error: "incorrect_credentials", status: 401 };
      }
    }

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

  return {
    initialize: () => fs.mkdir(accountsDir, { recursive: true, mode: 0o700 }),
    identify,
    authenticate,
    closeSession,
  };
}
