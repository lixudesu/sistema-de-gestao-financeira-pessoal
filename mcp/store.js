import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export const digest = value => createHash("sha256").update(value).digest("hex");
const serialize = state => JSON.stringify(state, null, 2);
const queues = new Map();

export function createStore(root) {
  const location = id => path.join(root, "users", id, "data.json");

  async function read(id) {
    let document;
    try {
      document = JSON.parse(await fs.readFile(location(id), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      document = {};
    }
    // Commit receipts and plan in one rename. Only the financial part goes to /api/state.
    const journal = document._sfMcp || { requests: [], history: [] };
    delete document._sfMcp;
    const state = Object.keys(document).length ? document : null;
    return { state, journal, revision: state ? `"${digest(serialize(state))}"` : '"empty"' };
  }

  function update(id, apply) {
    const task = (queues.get(id) || Promise.resolve()).then(async () => {
      const db = await read(id);
      const change = apply(db);
      if (!change.save) return change.result;
      const file = location(id);
      const raw = serialize(db.state);
      if (Buffer.byteLength(raw) > 5 * 1024 * 1024) throw new Error("payload_too_large");
      const output = serialize({ ...db.state, _sfMcp: db.journal });
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await fs.writeFile(file + ".tmp", output, { encoding: "utf8", mode: 0o600 });
      change.check?.();
      await fs.rename(file + ".tmp", file);
      return change.returnRevision ? `"${digest(raw)}"` : change.result;
    });
    const done = () => { if (queues.get(id) === barrier) queues.delete(id); };
    const barrier = task.then(done, done);
    queues.set(id, barrier);
    return task;
  }
  return { read, update };
}
