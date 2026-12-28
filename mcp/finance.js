import { randomUUID } from "node:crypto";
import { createLogic, createDefaultState, normalizeImportedState } from "../src/logic.js";
import { createLedger, period, totals } from "../src/ledger.js";
import { nameKey } from "../src/context.js";
import { requireThat, Problem } from "./catalog.js";
import { digest } from "./store.js";

const types = { bill: "gasto", extra: "extra", charge: "recebimento", subscription: "assinatura",
  template: "conta_fixa", purchase: "compra", credit: "emprestimo", card: "compra_cartao", bank: "cartao" };
const collections = { subscriptions: "subscription", templates: "template", charges: "charge",
  credits: "credit", creditCards: "bank", cardExpenses: "card" };
const cents = value => Math.round(value * 100);
const pad = n => String(n).padStart(2, "0");
const monthOf = ({year, month}) => year + "-" + pad(month + 1);
const dateOf = row => monthOf(row) + "-" + pad(row.day);
const index = s => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
const status = row => row.paid ? "concluido" : row.overdue ? "atrasado" : "pendente";
const listKey = key => key === "origens" ? "extraTypes" : "chargeTypes";
const contract = kind => kind === "credit" || kind === "purchase";
const includes = (name, term) => !term || nameKey(String(name)).includes(nameKey(term));

export const timezone = process.env.SF_TIMEZONE || "America/Sao_Paulo";
const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
export const localDate = () => clock.format(new Date());

function page(items, p, map = value => value) {
  const end = p.inicio + p.limite;
  return { total: items.length, proximo: end < items.length ? end : null, itens: items.slice(p.inicio, end).map(map) };
}

function summary(rows) {
  const t = totals(rows);
  return { saldo: cents(t.balance), entradas: cents(t.received), pagamentos: cents(t.paid),
    a_pagar: cents(t.pending), a_receber: cents(t.expected), atrasado: cents(t.overdue), despesas: cents(t.expenses) };
}

export function finance(owner, stored, day = localDate()) {
  const state = stored ? normalizeImportedState(structuredClone(stored)) : createDefaultState();
  const today = new Date(day + "T12:00:00");
  const context = { state, selectedMonth: today.getMonth(), selectedYear: today.getFullYear() };
  const logic = createLogic(context, today);
  // Limit expansion of imported schedules even when a client requests multiple reports.
  let remaining = 150000;
  const book = createLedger(context, today, logic, count => {
    remaining -= count;
    requireThat(remaining >= 0, "Planilha extensa. Reduza o intervalo ou divida a consulta.");
  });
  function select(value) {
    const { year, month } = period(index(value));
    context.selectedMonth = month;
    context.selectedYear = year;
    return { year, month };
  }

  function ref(kind, item, part = null) {
    return digest(JSON.stringify([owner, kind, item.id, part])).slice(0, 24);
  }
  const rowRef = r => ref(r.kind, r.item, r.part == null ? monthOf(r) : r.part);
  function describe(row) {
    return { ref: rowRef(row), tipo: types[row.kind], nome: row.name, vencimento: dateOf(row),
      centavos: row.manual ? null : cents(row.value), situacao: status(row),
      baixa: row.paidAt?.year ? monthOf(row.paidAt) : undefined, categoria: row.category || undefined,
      descricao: row.description || undefined, parcela: row.part == null ? undefined : row.part + 1,
      cadastro: ["bill","extra"].includes(row.kind) ? undefined : ref(row.kind, row.item) };
  }
  function records() {
    return Object.entries(collections).flatMap(([group, type]) => state[group].map(item => {
      const kind = type === "credit" && item.type === "purchase" ? "purchase" : type;
      return { group, item, kind, ref: ref(kind, item) };
    }));
  }
  function info({ kind, item, ref }) {
    const get = kind === "template" ? logic.getTemplateSnapshot : logic.getRecurringSnapshot;
    const current = ["subscription","template","charge"].includes(kind) ?
      get(item, context.selectedYear, context.selectedMonth) : item;
    const data = { ref, tipo: types[kind], nome: current.name, dia: current.dueDay,
      categoria: current.category, frequencia: current.frequency,
      inicio: item.startYear != null ? monthOf({ year: item.startYear, month: item.startMonth }) : undefined,
      encerrado_desde: item.endBefore ? monthOf(period(item.endBefore)) : undefined,
      centavos: current.value == null ? undefined : cents(current.value) };
    if (contract(kind) || kind === "card") {
      data.parcelas = item.installments;
      data.pagas = item.paid.length;
      data.total_centavos = cents(item.totalValue ?? item.value * item.installments);
      if (contract(kind)) {
        data.pago_centavos = cents(logic.getCreditPaidTotal(item));
        data.restante_centavos = cents(logic.getCreditRemainingTotal(item));
      } else {
        data.inicio = monthOf(period(item.startYear * 12 + item.startMonth + 1));
        data.cartao = refForCard(item.cardId);
      }
    }
    if (kind === "bank") {
      data.limite_centavos = cents(item.limit);
      data.disponivel_centavos = data.limite_centavos - cents(logic.getCardOutstandingTotal(item.id));
    }
    return data;
  }
  function refForCard(id) {
    const card = state.creditCards.find(c => c.id === id);
    return card && ref("bank", card);
  }
  function record(id, kinds) {
    const result = records().find(r => r.ref === id);
    requireThat(result && (!kinds || kinds.includes(result.kind)), "Cadastro incompatível ou inexistente.");
    return result;
  }
  function occurrence(p) {
    const rows = book.ledger(index(p.mes)).filter(r => rowRef(r) === p.ref);
    requireThat(rows.length === 1, "Ocorrência ausente ou ambígua. Consulte o mês do vencimento.");
    return rows[0];
  }
  function filtered(p) {
    const start = index(p.mes);
    const end = p.ate ? index(p.ate) : start;
    requireThat(end >= start && end - start < 12, "Escolha um período de até 12 meses.");
    return book.ledger(start, end).filter(row => (!p.tipo || types[row.kind] === p.tipo)
      && includes(row.name, p.nome) && (!p.categoria || row.category === p.categoria)
      && (!p.situacao || p.situacao === status(row)));
  }

  function query({ operacao: op, parametros: p }) {
    select(p.mes || p.de || day);
    const at = book.selectedIndex();
    switch (op) {
      case "resumo": return { mes: p.mes, criterio: "caixa", ...summary(book.monthlyMovements(book.ledger(at, at, true))) };
      case "resultado": {
        const start = p.acumulado ? at - context.selectedMonth : at;
        return { de: monthOf(period(start)), ate: p.mes, criterio: "vencimento", ...summary(book.ledger(start, at)) };
      }
      case "lancamentos": return page(filtered(p), p, describe);
      case "agenda": {
        requireThat(p.ate >= p.de && index(p.ate) - at < 12, "Intervalo inválido.");
        const rows = book.ledger(at, index(p.ate), p.incluir_atrasados);
        return page(rows.filter(r => dateOf(r) <= p.ate && (dateOf(r) >= p.de || (p.incluir_atrasados && r.overdue))), p, describe);
      }
      case "detalhe": return describe(occurrence(p));
      case "cadastros": return page(records().filter(r => !p.tipo || types[r.kind] === p.tipo)
        .map(info).filter(item => includes(item.nome, p.nome)), p);
      case "parcelas": {
        const rec = record(p.ref, ["purchase","credit"]);
        return { ...info(rec), ...page(book.creditSchedule(rec.item), p, r => ({
          ...describe(r), historica: r.historical, acrescimo_centavos: cents(r.lateFee || 0),
        })) };
      }
      case "fatura": {
        const card = record(p.cartao, ["bank"]);
        const rows = book.ledger(at).filter(r => r.kind === "card" && r.item.cardId === card.item.id);
        return { ...info(card), mes: p.mes, ...summary(rows), ...page(rows, p, describe) };
      }
      case "opcoes": return page(state.settings[listKey(p.lista)], p);
      default: throw new Problem("Consulta inválida.");
    }
  }

  function change({ operacao: op, parametros: p }) {
    const when = select(p.mes || p.data || p.inicio || p.primeiro_vencimento || day);
    const item = { id: randomUUID(), name: p.nome };
    const value = p.centavos ? p.centavos / 100 : null;
    const start = { startYear: when.year, startMonth: when.month };
    const checkCategory = () => requireThat(!p.categoria || state.settings.chargeTypes.includes(p.categoria),
      "Selecione uma categoria existente ou cadastre uma opção.");
    switch (op) {
      case "registrar_extra":
      case "criar_gasto": {
        const data = logic.getMonthData();
        const day = Number(p.data.slice(8));
        if (op === "registrar_extra") data.extras.push({ ...item, value, day });
        else data.bills.push({ ...item, value, dueDay: day, paid: p.pago, paidAt: p.pago ? when : null });
        break;
      }
      case "criar_recebimento":
      case "criar_assinatura":
      case "criar_conta_fixa": {
        checkCategory();
        const group = { criar_recebimento: "charges", criar_assinatura: "subscriptions", criar_conta_fixa: "templates" }[op];
        const frequency = { unica: "once", mensal: "monthly", anual: "annual" }[p.frequencia] || "monthly";
        state[group].push({ ...item, ...start, value, dueDay: p.dia, frequency,
          dueMonth: frequency === "monthly" ? null : when.month, revisions: [],
          category: p.categoria, description: p.descricao });
        break;
      }
      case "criar_compra":
      case "criar_emprestimo":
      case "editar_contrato": {
        const rec = p.ref && record(p.ref, ["credit","purchase"]);
        const kind = rec ? rec.kind : op === "criar_compra" ? "purchase" : "credit";
        requireThat((kind === "credit") === !!p.parcela_centavos, "Confira o valor da parcela do empréstimo.");
        const before = rec && info(rec);
        const error = logic.saveContract(kind, rec?.item, { ...when, name: p.nome, total: p.total_centavos / 100,
          value: p.parcela_centavos / 100, parts: p.parcelas, previous: p.pagas_antes, day: p.dia });
        requireThat(!error, error);
        return before;
      }
      case "criar_cartao":
      case "editar_cartao": {
        const rec = p.ref && record(p.ref, ["bank"]);
        const before = rec && info(rec);
        const card = rec?.item || { ...item, ...start };
        Object.assign(card, { name: p.nome, limit: p.limite_centavos / 100, dueDay: p.dia });
        if (!rec) state.creditCards.push(card);
        return before;
      }
      case "compra_cartao":
      case "editar_compra_cartao": {
        const card = record(p.cartao, ["bank"]).item;
        const rec = p.ref && record(p.ref, ["card"]);
        const before = rec && info(rec);
        const purchase = rec?.item || { ...item, paid: [] };
        requireThat(!purchase.paid.some(i => i >= p.parcelas), "Há pagamentos em parcelas removidas.");
        const first = period(index(p.primeira_fatura) - 1);
        Object.assign(purchase, { name: p.nome, totalValue: p.total_centavos / 100, installments: p.parcelas,
          cardId: card.id, startYear: first.year, startMonth: first.month });
        if (!rec) state.cardExpenses.push(purchase);
        return { ...before, nome_cartao: card.name };
      }
      case "editar_recorrencia":
      case "encerrar_recorrencia": {
        const rec = record(p.ref, ["charge","template","subscription"]);
        const before = info(rec);
        const target = rec.item;
        const at = index(p.mes);
        requireThat(at >= target.startYear * 12 + target.startMonth && (!target.endBefore || at < target.endBefore),
          "Mês fora da vigência.");
        if (op === "encerrar_recorrencia") {
          const paidLater = Object.entries(state.years).some(([year, data]) =>
            Object.entries(data.months).some(([month, m]) => year * 12 + Number(month) >= at &&
              (rec.kind === "template" ? m.templateValues?.[target.id]?.paid : m[rec.kind + "Paid"]?.[target.id])));
          requireThat(!paidLater, "Há baixas após a data de encerramento.");
          target.endBefore = at;
        } else {
          checkCategory();
          requireThat(rec.kind === "charge" || !(p.categoria || p.descricao), "Categoria e descrição pertencem a A receber.");
          const read = rec.kind === "template" ? logic.getTemplateSnapshot : logic.getRecurringSnapshot;
          const current = read(target, when.year, when.month);
          logic.upsertRecurringRevision(target, { ...current, name: p.nome, value, dueDay: p.dia,
            description: p.descricao ?? current.description, category: p.categoria ?? current.category }, when.year, when.month);
        }
        return before;
      }
      case "adicionar_opcao":
      case "remover_opcao": {
        const options = state.settings[listKey(p.lista)];
        const i = options.findIndex(v => nameKey(v) === nameKey(p.nome));
        if (op === "adicionar_opcao") {
          requireThat(i < 0, "Opção já cadastrada.");
          options.unshift(p.nome);
        } else {
          requireThat(i >= 0, "Opção ausente.");
          options.splice(i, 1);
        }
        break;
      }
      case "excluir": {
        if (p.todos && !p.mes) {
          const rec = record(p.ref);
          requireThat(rec.kind !== "bank" || !state.cardExpenses.some(i => i.cardId === rec.item.id), "Cartão com compras vinculadas.");
          state[rec.group] = state[rec.group].filter(i => i !== rec.item);
          return info(rec);
        }
        requireThat(p.mes && !p.todos, "Confirme o alcance da exclusão.");
        const row = occurrence(p);
        requireThat(["bill","extra"].includes(row.kind), "Use a referência do cadastro para excluir uma série.");
        const items = logic.getMonthData()[row.kind + "s"];
        items.splice(items.indexOf(row.item), 1);
        return describe(row);
      }
      case "exportar": {
        const rows = filtered(p);
        requireThat(rows.length <= 5000, "Limite de 5000 itens. Reduza o período.");
        return { registros: rows.length };
      }
      default: {
        const row = occurrence(p);
        const before = describe(row);
        if (op === "editar_avulso") {
          requireThat(["bill","extra"].includes(row.kind), "Escolha gasto avulso ou extra.");
          Object.assign(row.item, { name: p.nome, value, [row.kind === "bill" ? "dueDay" : "day"]: p.dia });
        } else if (op === "valor_do_mes") {
          requireThat(row.kind === "template", "Escolha uma conta fixa.");
          const data = logic.getMonthData();
          data.templateValues ??= {};
          const saved = data.templateValues[row.item.id] ??= {};
          saved.value = value;
        } else if (op === "reagendar_parcela") {
          requireThat(contract(row.kind), "Escolha uma parcela de compra ou empréstimo.");
          row.item.dueMonths ??= {};
          row.item.dueMonths[row.part] = index(p.novo_mes);
        } else {
          requireThat(row.kind !== "extra" && !!row.paid === (op === "desfazer_baixa"), "Situação incompatível com a baixa.");
          if (!row.paid) {
            requireThat(!!row.incoming === (op === "registrar_recebimento"), "Tipo de baixa incorreto.");
            requireThat(!!row.manual === !!p.valor_centavos, "Informe o valor somente para uma conta variável em aberto.");
            requireThat(!p.acrescimo_centavos || (row.overdue && ["bill","template","credit","purchase"].includes(row.kind)),
              "Acréscimo incompatível com esta despesa.");
            select(p.pago_em || p.recebido_em);
          }
          book.togglePayment(row, (p.acrescimo_centavos || 0) / 100, row.manual ? p.valor_centavos / 100 : null);
        }
        return before;
      }
    }
  }

  return { state, query, change, exportRows: p => filtered(p).map(describe) };
}
