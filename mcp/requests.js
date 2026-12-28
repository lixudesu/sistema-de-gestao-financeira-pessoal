import { randomUUID } from "node:crypto";
import { digest } from "./store.js";
import { parse, requireThat } from "./catalog.js";
import { finance, localDate } from "./finance.js";

const minute = 60_000;
const lifetime = 30 * 24 * 60 * minute;
const stamp = () => Date.now();

function receipt(r) {
  return { id: r.id, estado: r.status, prazo: r.status === "pendente" ? new Date(r.until).toISOString() : undefined,
    operacoes: r.ops, arquivo: r.download ? "Disponível em Configurações → MCP por 10 minutos." : undefined };
}

export function createRequests(store, access) {
  function valid(r, owner) {
    const g = access.find(r.connection);
    return g?.owner === owner && r.rights.every(right => g.rights.includes(right));
  }

  function pending(r, db, owner) {
    return r.status === "pendente" && r.until > stamp() && r.revision === db.revision && valid(r, owner);
  }

  function overview(db, owner) {
    const waiting = [], files = [];
    for (const r of db.journal.requests) {
      if (pending(r, db, owner)) waiting.push({ id: r.id, client: access.find(r.connection).name,
        until: r.until, changes: r.changes });
      if (r.download && r.until > stamp() && valid(r, owner) && r.revision === db.revision) {
        files.push({ id: r.id, format: r.download.formato, month: r.download.mes });
      }
    }
    return { waiting, files, history: db.journal.history.slice(-20).reverse() };
  }

  function log(db, r) {
    db.journal.history.push({ at: stamp(), client: access.find(r.connection)?.name, ops: r.ops,
      status: r.status, id: r.id, targets: r.targets });
    db.journal.history = db.journal.history.slice(-100);
  }

  function settle(db, r, owner, approve, engine, directGrant) {
    requireThat(pending(r, db, owner), "Pedido expirado, revogado ou planilha atualizada. Faça uma nova consulta.");
    if (approve) {
      if (!engine) {
        engine = finance(owner, db.state, r.day);
        for (const change of r.changes) {
          const checked = parse(access.find(r.connection), change, false);
          engine.change(checked);
        }
      }
      if (r.ops[0] === "exportar") {
        r.download = r.changes[0].parametros;
        r.until = stamp() + 10 * minute;
      } else db.state = engine.state;
    }
    r.status = approve ? "concluido" : "recusado";
    delete r.changes;
    log(db, r);
    return { save: true, result: receipt(r), check: () => requireThat(valid(r, owner) && (!directGrant || access.current(directGrant)), "Acesso revogado.") };
  }

  function submit(grant, { chave, revisao, acoes }) {
    return store.update(grant.owner, db => {
      const current = grant;
      requireThat(access.current(grant), "Conexão expirada.");
      const changes = acoes.map(input => parse(current, input, false));
      const hash = digest(JSON.stringify(changes));
      const key = digest(current.id + ":" + chave);
      const requests = db.journal.requests = db.journal.requests.filter(r => stamp() - r.created < lifetime);
      for (const r of requests) {
        if (r.status === "pendente" && !pending(r, db, current.owner)) {
          r.status = "expirado";
          delete r.changes;
        }
        if (r.until < stamp()) delete r.download;
      }
      const previous = requests.find(r => r.key === key);
      if (previous) {
        requireThat(previous.hash === hash, "Chave já usada com outros parâmetros.");
        return { result: receipt(previous) };
      }
      requireThat(requests.length < 5000 && requests.filter(r => r.status === "pendente").length < 30,
        "Limite de solicitações atingido.");
      requireThat(!changes.some(c => c.right === "export") || changes.length === 1, "Solicite a exportação separadamente.");
      if (revisao || changes.some(c => c.parametros.ref || c.parametros.cartao)) {
        requireThat(revisao === db.revision, "Consulte de novo e informe a revisão atual.");
      }
      const day = localDate();
      const engine = finance(current.owner, db.state, day);
      for (const c of changes) c.antes = engine.change(c);
      const r = { id: randomUUID(), connection: current.id, key, hash, changes, day, revision: db.revision,
        created: stamp(), until: stamp() + 10 * minute, status: "pendente",
        targets: changes.map(c => c.parametros.ref || c.parametros.cartao || c.parametros.data || c.parametros.inicio || c.parametros.mes || c.parametros.lista || c.parametros.primeiro_vencimento || null),
        ops: changes.map(c => c.operacao), rights: changes.map(c => c.right) };
      requests.push(r);
      if (current.direct && changes.length === 1 && changes[0].right === "create" &&
          !["mensal","anual"].includes(changes[0].parametros.frequencia)) {
        return settle(db, r, current.owner, true, engine, current);
      }
      log(db, r);
      return { save: true, result: receipt(r), check: () => requireThat(valid(r, current.owner), "Acesso revogado.") };
    });
  }

  function decide(owner, id, allow) {
    return store.update(owner, db => {
      const r = db.journal.requests.find(item => item.id === id);
      requireThat(r, "Pedido indisponível.");
      return settle(db, r, owner, allow);
    });
  }

  async function status(grant, id) {
    const db = await store.read(grant.owner);
    const r = db.journal.requests.find(item => item.id === id && item.connection === grant.id);
    requireThat(r && access.current(grant) && valid(r, grant.owner), "Recibo indisponível.");
    if (r.status === "pendente" && !pending(r, db, grant.owner)) return { id, estado: "expirado" };
    if (r.download && (r.until <= stamp() || r.revision !== db.revision)) delete r.download;
    return receipt(r);
  }

  async function download(owner, id) {
    const db = await store.read(owner);
    const r = db.journal.requests.find(item => item.id === id);
    requireThat(r?.download && valid(r, owner) && r.until > stamp() && r.revision === db.revision, "Arquivo indisponível.");
    const rows = finance(owner, db.state, r.day).exportRows(r.download);
    if (r.download.formato === "json") return { format: "json", body: JSON.stringify(rows) };
    const fields = ["tipo","nome","centavos","vencimento","situacao","baixa","categoria","descricao","parcela"];
    const cell = value => {
      const text = String(value ?? "").replace(/[\r\n\t]/g, " ");
      const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    return { format: "csv", body: "\uFEFF" + [fields.join(";"), ...rows.map(row =>
      fields.map(key => cell(row[key])).join(";"))].join("\r\n") };
  }
  return { overview, submit, decide, status, download };
}
