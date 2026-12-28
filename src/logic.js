import { app, STORAGE_KEY, today, lists, nameKey } from "./context.js";

const REMOTE_STATE_ENDPOINT = "/api/state";
let draftStorageKey = null;
let serverAccountId = null;
let remoteRevision = null;
let remoteSaveChain = Promise.resolve();
let pendingDraft = null;

function createDefaultState() {
  return {
    settings: {
      extraTypes: [...lists.extraTypes.defaults],
      chargeTypes: [...lists.chargeTypes.defaults],
    },
    years: {},
    subscriptions: [],
    charges: [],
    templates: [],
    credits: [],
    creditCards: [],
    cardExpenses: [],
  };
}

function loadState() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return createDefaultState();
    return normalizeImportedState(JSON.parse(stored));
  } catch {
    return createDefaultState();
  }
}

function saveState() {
  if (draftStorageKey !== null) {
    setPendingDraft({
      state: structuredClone(app.state),
      revision: pendingDraft ? pendingDraft.revision : remoteRevision,
    });
    if (remoteRevision !== null) queueRemoteSave();
    return;
  }
  persistLocalState(app.state);
}

function persistLocalState(snapshot) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    showSyncStatus("O navegador bloqueou o salvamento local. Exporte um backup em Configuração.");
  }
}

function readPendingDraft() {
  try {
    return JSON.parse(sessionStorage.getItem(draftStorageKey));
  } catch {
    return null;
  }
}

function setPendingDraft(draft) {
  pendingDraft = draft;
  try {
    if (draft) sessionStorage.setItem(draftStorageKey, JSON.stringify(draft));
    else sessionStorage.removeItem(draftStorageKey);
  } catch {
    // The open tab still has the draft if browser storage is unavailable.
  }
}

async function hasPendingChanges() {
  await remoteSaveChain;
  return pendingDraft !== null;
}

function clearPendingChanges() {
  setPendingDraft(null);
}

function showSyncStatus(message = "", action = null) {
  document.getElementById("sync-status").hidden = !message;
  document.getElementById("sync-message").textContent = message;
  const reloadButton = document.getElementById("sync-reload");
  reloadButton.hidden = action === null;
  reloadButton.textContent = action === "conflict" ? "Carregar dados do servidor" : "Entrar novamente";
  reloadButton.onclick = () => {
    if (action === "conflict") {
      if (!window.confirm("Carregar os dados do servidor e descartar as alterações desta aba?")) return;
      clearPendingChanges();
    }
    window.location.reload();
  };
}

async function requestRemoteState(resource, init = {}, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(resource, {
      ...init,
      headers: { ...init.headers, "X-SF-Account": serverAccountId },
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function refreshRemote() {
  if (!serverAccountId || pendingDraft || !remoteRevision) return false;
  const previous = remoteRevision;
  const response = await requestRemoteState(REMOTE_STATE_ENDPOINT, { headers: { "If-None-Match": previous } });
  if (response.status === 304) return false;
  if (!response.ok) {
    if (response.status === 401) showSyncStatus("A sessão terminou.", "login");
    return false;
  }
  const { state } = await response.json();
  if (previous !== remoteRevision || pendingDraft || document.querySelector("dialog[open]")) return false;
  app.state = state ? normalizeImportedState(state) : createDefaultState();
  remoteRevision = response.headers.get("ETag");
  return true;
}

async function fetchRemoteState() {
  const response = await requestRemoteState(REMOTE_STATE_ENDPOINT, {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`remote_${response.status}`);
  }

  const payload = await response.json();
  remoteRevision = response.headers.get("ETag");
  return payload?.state ?? null;
}

async function writeRemoteState(draft) {
  const response = await requestRemoteState(
    REMOTE_STATE_ENDPOINT,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "If-Match": draft.revision,
      },
      body: JSON.stringify({ state: draft.state }),
    },
    3000,
  );

  if (!response.ok) {
    throw new Error(`remote_${response.status}`);
  }

  return response.headers.get("ETag");
}

function queueRemoteSave() {
  remoteSaveChain = remoteSaveChain.then(async () => {
    const draft = pendingDraft;
    if (!draft) return;

    try {
      if (draft.revision !== remoteRevision) throw new Error("remote_412");
      remoteRevision = await writeRemoteState(draft);
      setPendingDraft(pendingDraft === draft ? null : { ...pendingDraft, revision: remoteRevision });
      showSyncStatus();
    } catch (error) {
      if (error?.message === "remote_412") {
        showSyncStatus("Os dados do servidor mudaram. Exporte um backup em Configuração para guardar as alterações desta aba antes de carregar os dados do servidor.", "conflict");
      } else if (error?.message === "remote_401") {
        showSyncStatus("A sessão terminou. Entre novamente nesta aba para reenviar as alterações.", "login");
      } else {
        showSyncStatus("As alterações aguardam envio ao servidor. Mantenha esta aba aberta e recarregue quando a conexão voltar para tentar novamente.");
      }
    }
  });
}

async function hydrateState(accountId) {
  if (!accountId) return loadState();

  serverAccountId = accountId;
  draftStorageKey = `${STORAGE_KEY}:${accountId}:server-draft`;
  pendingDraft = readPendingDraft();

  try {
    const remoteState = await fetchRemoteState();
    if (pendingDraft) {
      if (JSON.stringify(pendingDraft.state) !== JSON.stringify(remoteState)) {
        queueRemoteSave();
        return normalizeImportedState(pendingDraft.state);
      }
      setPendingDraft(null);
    }
    return remoteState ? normalizeImportedState(remoteState) : createDefaultState();
  } catch (error) {
    if (!pendingDraft || error?.message === "remote_401") throw error;
    showSyncStatus("Servidor indisponível. Suas alterações continuam nesta aba. Recarregue quando a conexão voltar.");
    return normalizeImportedState(pendingDraft.state);
  }
}

function normalizeImportedState(payload) {
  const base = createDefaultState();
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !payload.years || typeof payload.years !== "object") {
    throw new Error("Arquivo de backup inválido.");
  }

  const years = payload.years;
  if (Array.isArray(years)) throw new Error("Anos inválidos.");
  for (const key of ["credits", "cardExpenses", "creditCards", "subscriptions", "charges", "templates"]) {
    const items = payload[key] ?? [];
    if (!Array.isArray(items)) throw new Error("Lista inválida.");
    for (const item of items) {
      if (!item?.id || Object.hasOwn(Object.prototype, item.id)) throw new Error("Cadastro inválido.");
      if (key === "credits" || key === "cardExpenses") {
        const count = Number(item.installments);
        if (!Number.isInteger(count) || count < 1 || count > 1200) throw new Error("Parcelas inválidas.");
        item.installments = count;
        item.paid = [...new Set((item.paid ?? []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < count))];
      }
    }
  }

  for (const year of Object.values(years)) {
    if (!year?.months || typeof year.months !== "object") throw new Error("Ano inválido no backup.");
    for (const data of Object.values(year.months)) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Mês inválido.");
      data.extras ??= [];
      data.bills ??= [];
      // Preserve explicitly recorded amounts without projecting the old default salary.
      if (Number(data.baseSalary)) {
        data.extras.push({ id: uid("income"), name: "Renda registrada", value: Number(data.baseSalary) });
      }
      if (Number(data.extraIncome)) {
        data.extras.push({ id: uid("extra"), name: "Extra anterior", value: Number(data.extraIncome) });
      }
      delete data.baseSalary;
      delete data.extraIncome;
    }
  }
  const settings = { ...base.settings, ...payload.settings };
  delete settings.baseSalary;
  // Add starter options once to older plans. Respect later removals, even an empty list.
  for (const key of Object.keys(lists)) {
    const values = Array.isArray(settings[key]) ? settings[key] : [];
    const names = new Map();
    for (const name of values) {
      if (typeof name === "string" && name.trim()) names.set(nameKey(name), name.trim());
    }
    if (!Array.isArray(payload.settings?.chargeTypes) || !Array.isArray(payload.settings?.[key])) {
      for (const name of lists[key].defaults) {
        if (!names.has(nameKey(name))) names.set(nameKey(name), name);
      }
    }
    settings[key] = [...names.values()];
  }

  return {
    ...base,
    ...payload,
    settings,
    years,
    subscriptions: Array.isArray(payload.subscriptions) ? payload.subscriptions : [],
    charges: Array.isArray(payload.charges) ? payload.charges : [],
    templates: Array.isArray(payload.templates) ? payload.templates : [],
    credits: Array.isArray(payload.credits) ? payload.credits : [],
    creditCards: Array.isArray(payload.creditCards) ? payload.creditCards : [],
    cardExpenses: Array.isArray(payload.cardExpenses) ? payload.cardExpenses : [],
  };
}
function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function exportBackup() {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const blob = new Blob([JSON.stringify(app.state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `sf-backup-${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
function money(value) {
  return currency.format(numberValue(value));
}

function numberValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function clampDay(value) {
  const day = Math.round(numberValue(value));
  return Math.max(1, Math.min(31, day || 1));
}

function clampInstallments(value) {
  const installments = Math.round(numberValue(value));
  return Math.max(1, installments || 1);
}

function splitInstallments(total, installments) {
  const count = clampInstallments(installments);
  return Array.from({ length: count }, (_, index) => partValue(total, count, index));
}

function partValue(total, count, index) {
  const cents = Math.max(0, Math.round(numberValue(total) * 100));
  return (Math.floor(cents / count) + (index < cents % count ? 1 : 0)) / 100;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

// One independent financial context per plan. The browser binds its own instance below.
export function createLogic(app, today, saveState = () => {}) {
  function normalizeRecurringItem(item, kind) {
    return {
      ...item,
      frequency: item.frequency || "monthly",
      dueMonth: Number.isInteger(item.dueMonth) ? item.dueMonth : item.startMonth ?? app.selectedMonth,
      revisions: Array.isArray(item.revisions) ? item.revisions : [],
      description: kind === "charge" ? item.description || "" : undefined,
    };
  }

  function normalizeTemplateItem(item) {
    let inferredStart = null;

    const years = item.startYear == null ? app.state.years : {};
    Object.entries(years).forEach(([yearKey, yearData]) => {
      Object.keys(yearData.months || {}).forEach((monthKey) => {
        const saved = yearData.months?.[monthKey]?.templateValues?.[item.id];
        if (!saved) return;
        const candidate = {
          year: Number(yearKey),
          month: Number(monthKey),
        };
        if (!inferredStart || getMonthIndex(candidate.year, candidate.month) < getMonthIndex(inferredStart.year, inferredStart.month)) {
          inferredStart = candidate;
        }
      });
    });

    return {
      ...item,
      revisions: Array.isArray(item.revisions) ? item.revisions : [],
      value:
        item.value === null || item.value === undefined || item.value === ""
          ? null
          : numberValue(item.value),
      startYear: Number.isInteger(item.startYear) ? item.startYear : inferredStart?.year ?? today.getFullYear(),
      startMonth: Number.isInteger(item.startMonth) ? item.startMonth : inferredStart?.month ?? today.getMonth(),
    };
  }

  function ensureYear(year) {
    if (!app.state.years[year]) {
      app.state.years[year] = { months: {} };
    }
    return app.state.years[year];
  }

  function ensureMonth(year, month) {
    const yearData = ensureYear(year);
    const key = String(month);
    if (!yearData.months[key]) {
      yearData.months[key] = {
        extras: [],
        bills: [],
        subscriptionPaid: {},
        chargePaid: {},
        templateValues: {},
      };
    }
    return yearData.months[key];
  }

  function getMonthData() {
    return ensureMonth(app.selectedYear, app.selectedMonth);
  }

  function readMonthData(year, month) {
    return app.state.years[year]?.months?.[String(month)] || null;
  }

  function getMonthIndex(year, month) {
    return year * 12 + month;
  }

  function getRecurringSnapshot(item, year, month) {
    const normalized = normalizeRecurringItem(item, item.description !== undefined ? "charge" : "subscription");
    const base = {
      name: normalized.name,
      description: normalized.description,
      category: normalized.category,
      value: numberValue(normalized.value),
      dueDay: normalized.dueDay,
      dueMonth: normalized.dueMonth,
      frequency: normalized.frequency,
    };

    const targetIndex = getMonthIndex(year, month);
    normalized.revisions
      .slice()
      .sort((a, b) => getMonthIndex(a.year, a.month) - getMonthIndex(b.year, b.month))
      .forEach((revision) => {
        if (getMonthIndex(revision.year, revision.month) <= targetIndex) {
          Object.assign(base, revision);
        }
      });

    return base;
  }

  function getTemplateSnapshot(item, year, month) {
    const normalized = normalizeTemplateItem(item);
    const base = {
      name: normalized.name,
      value: normalized.value === null || normalized.value === undefined ? null : numberValue(normalized.value),
      dueDay: normalized.dueDay,
      startYear: normalized.startYear,
      startMonth: normalized.startMonth,
    };

    const targetIndex = getMonthIndex(year, month);
    normalized.revisions
      .slice()
      .sort((a, b) => getMonthIndex(a.year, a.month) - getMonthIndex(b.year, b.month))
      .forEach((revision) => {
        if (getMonthIndex(revision.year, revision.month) <= targetIndex) {
          Object.assign(base, revision);
        }
      });

    return base;
  }

  function upsertRecurringRevision(item, payload, year, month) {
    item.revisions = Array.isArray(item.revisions) ? item.revisions : [];
    const targetIndex = getMonthIndex(year, month);
    const startIndex = getMonthIndex(item.startYear ?? year, item.startMonth ?? month);
    const parsedDueMonth = payload.dueMonth === "" || payload.dueMonth === null || payload.dueMonth === undefined ? null : Number(payload.dueMonth);
    const sanitized = {
      year,
      month,
      name: payload.name,
      value: payload.value === null ? null : numberValue(payload.value),
      dueDay: clampDay(payload.dueDay),
      dueMonth: payload.frequency === "annual" || payload.frequency === "once" ? parsedDueMonth : null,
      frequency: payload.frequency,
    };

    if (payload.category !== undefined) sanitized.category = payload.category;
    if (payload.description !== undefined) {
      sanitized.description = payload.description;
    }

    if (targetIndex <= startIndex) {
      item.name = sanitized.name;
      item.value = sanitized.value;
      item.dueDay = sanitized.dueDay;
      item.dueMonth = sanitized.dueMonth;
      item.frequency = sanitized.frequency;
      if (sanitized.frequency === "once" && sanitized.dueMonth !== null) {
        item.startMonth = sanitized.dueMonth;
      }
      if (payload.description !== undefined) item.description = payload.description;
      if (payload.category !== undefined) item.category = payload.category;
      return;
    }

    const existing = item.revisions.find((revision) => revision.year === year && revision.month === month);
    if (existing) {
      Object.assign(existing, sanitized);
    } else {
      item.revisions.push(sanitized);
    }
  }

  function getCreditPayment(credit, index) {
    const key = String(index);
    const payment = credit?.payments && typeof credit.payments === "object" ? credit.payments[key] : null;
    return payment && typeof payment === "object" ? payment : null;
  }

  function getCreditHistoricalPaidCount(credit) {
    const installments = clampInstallments(credit.installments);
    const explicitCount = Math.round(numberValue(credit.historicalPaidCount));
    if (Object.prototype.hasOwnProperty.call(credit, "historicalPaidCount")) {
      return Math.max(0, Math.min(installments, explicitCount));
    }

    const paid = new Set(getCreditPaidIndexes(credit));
    const startIndex = getMonthIndex(credit.startYear ?? app.selectedYear, credit.startMonth ?? app.selectedMonth);
    let inferredCount = 0;

    for (let index = 0; index < installments; index += 1) {
      if (!paid.has(index)) break;
      const payment = getCreditPayment(credit, index);
      if (payment?.historical) {
        inferredCount += 1;
        continue;
      }
      const dueIndex = startIndex + index;
      const dueRef = { year: Math.floor(dueIndex / 12), month: dueIndex % 12 };
      const paymentHasDate = Number.isInteger(Number(payment?.year)) && Number.isInteger(Number(payment?.month));
      const looksLikeOldPaidCount =
        !paymentHasDate ||
        (Number(payment.year) === dueRef.year && Number(payment.month) === dueRef.month && numberValue(payment.lateFee) === 0);
      if (!looksLikeOldPaidCount) break;
      inferredCount += 1;
    }

    return inferredCount;
  }

  function getCreditLateFee(credit, index) {
    const payment = getCreditPayment(credit, index);
    if (payment && payment.lateFee !== undefined) return numberValue(payment.lateFee);
    const legacyLateFees = credit?.lateFees && typeof credit.lateFees === "object" ? credit.lateFees : {};
    return numberValue(legacyLateFees[String(index)]);
  }

  function installmentValue(credit, index) {
    if (credit.type === "purchase") return partValue(credit.totalValue, credit.installments, index);
    return numberValue(credit.value);
  }

  function getCreditInstallmentAmount(credit, index) {
    return installmentValue(credit, index) + getCreditLateFee(credit, index);
  }

  function getCreditPaidIndexes(credit) {
    return (Array.isArray(credit.paid) ? credit.paid : [])
      .map((item) => Number(item))
      .filter((item) => Number.isInteger(item) && item >= 0 && item < clampInstallments(credit.installments))
      .sort((a, b) => a - b);
  }

  function getCreditPaidTotal(credit) {
    return getCreditPaidIndexes(credit).reduce((sum, index) => sum + getCreditInstallmentAmount(credit, index), 0);
  }

  function getCreditRemainingTotal(credit) {
    const paid = new Set(getCreditPaidIndexes(credit));
    let total = 0;
    for (let index = 0; index < clampInstallments(credit.installments); index += 1) {
      if (!paid.has(index)) total += installmentValue(credit, index);
    }
    return total;
  }

  function getCreditDueRef(credit, index, historical = getCreditHistoricalPaidCount(credit)) {
    const startIndex = getMonthIndex(credit.startYear ?? app.selectedYear, credit.startMonth ?? app.selectedMonth);
    const custom = credit.dueMonths?.[index];
    const dueIndex = Number.isInteger(custom) && custom >= 1900 * 12 && custom < 2201 * 12
      ? custom : startIndex + index - historical;
    return { year: Math.floor(dueIndex / 12), month: dueIndex % 12 };
  }

  function setCreditInstallmentPaid(creditId, index, paid, persist = true, paymentInfo = {}) {
    const credit = app.state.credits.find((item) => item.id === creditId);
    if (!credit) return;
    const normalizedIndex = Number(index);
    if (!Number.isInteger(normalizedIndex)) return;
    credit.historicalPaidCount ??= getCreditHistoricalPaidCount(credit);
    credit.paid = getCreditPaidIndexes(credit);
    credit.payments = credit.payments && typeof credit.payments === "object" ? credit.payments : {};
    if (paid && !credit.paid.includes(normalizedIndex)) credit.paid.push(normalizedIndex);
    if (paid) {
      const dueRef = getCreditDueRef(credit, normalizedIndex);
      const existing = getCreditPayment(credit, normalizedIndex) || {};
      const parsedYear = Number(paymentInfo.year);
      const parsedMonth = Number(paymentInfo.month);
      const existingYear = Number(existing.year);
      const existingMonth = Number(existing.month);
      credit.payments[String(normalizedIndex)] = {
        year: Number.isInteger(parsedYear) ? parsedYear : Number.isInteger(existingYear) ? existingYear : dueRef.year,
        month: Number.isInteger(parsedMonth) ? parsedMonth : Number.isInteger(existingMonth) ? existingMonth : dueRef.month,
        lateFee: numberValue(paymentInfo.lateFee ?? existing.lateFee ?? getCreditLateFee(credit, normalizedIndex)),
      };
    }
    if (!paid) {
      const previous = getCreditHistoricalPaidCount(credit);
      if (normalizedIndex < previous) {
        // Keep the remaining due dates and historical payments when reopening just one installment.
        const start = getMonthIndex(credit.startYear, credit.startMonth) - previous + normalizedIndex;
        credit.startYear = Math.floor(start / 12);
        credit.startMonth = start % 12;
        credit.historicalPaidCount = normalizedIndex;
        for (let part = normalizedIndex + 1; part < previous; part++) {
          credit.payments[part] = { historical: true, lateFee: 0 };
        }
      }
      credit.paid = credit.paid.filter((item) => item !== normalizedIndex);
      delete credit.payments[String(normalizedIndex)];
      if (credit.lateFees && typeof credit.lateFees === "object") delete credit.lateFees[String(normalizedIndex)];
    }
    credit.paid.sort((a, b) => a - b);
    if (persist) saveState();
  }

  function setCreditPaidCount(creditId, count, persist = true) {
    const credit = app.state.credits.find((item) => item.id === creditId);
    if (!credit) return;
    const target = Math.max(0, Math.min(clampInstallments(credit.installments), Math.round(numberValue(count))));
    const existingPayments = credit.payments && typeof credit.payments === "object" ? credit.payments : {};
    const previous = getCreditHistoricalPaidCount(credit);
    const realPaidIndexes = getCreditPaidIndexes(credit).filter(index => index >= Math.max(target, previous));

    credit.historicalPaidCount = target;
    credit.payments = {};
    Array.from({ length: target }, (_, index) => index).forEach((index) => {
      credit.payments[String(index)] = { historical: true, lateFee: 0 };
    });
    realPaidIndexes.forEach((index) => {
      credit.payments[index] = existingPayments[index] || {};
    });
    credit.paid = [...new Set([...Array.from({ length: target }, (_, index) => index), ...realPaidIndexes])].sort((a, b) => a - b);
    if (persist) saveState();
  }

  function getCardOutstandingTotal(cardId) {
    return app.state.cardExpenses
      .filter((expense) => expense.cardId === cardId)
      .reduce((sum, expense) => {
        const values = splitInstallments(expense.totalValue, expense.installments);
        return (
          sum +
          values.reduce((expenseSum, value, index) => {
            return expenseSum + (expense.paid?.includes(index) ? 0 : value);
          }, 0)
        );
      }, 0);
  }

  function saveContract(kind, item, data) {
    const previous = Number(data.previous);
    const parts = Number(data.parts);
    if (previous > parts) return "As parcelas já pagas ultrapassam o total.";
    const history = item ? getCreditHistoricalPaidCount(item) : 0;
    const payments = (item?.paid || []).filter(index => index >= history);
    if (payments.some(index => index >= parts || index < previous)) {
      return "Há pagamentos registrados nessas parcelas. Desfaça-os antes de mudar a numeração.";
    }
    const credit = item ?? { id: uid(kind), paid: [], historicalPaidCount: 0 };
    Object.assign(credit, {
      type: kind, name: data.name, installments: parts, totalValue: Number(data.total),
      value: kind === "purchase" ? Number(data.total) / parts : Number(data.value),
      startYear: Number(data.year), startMonth: Number(data.month), dueDay: Number(data.day),
    });
    if (credit.dueMonths) {
      for (const key of Object.keys(credit.dueMonths)) {
        if (Number(key) >= parts) delete credit.dueMonths[key];
      }
    }
    if (!item) app.state.credits.push(credit);
    if (!item || previous !== history) setCreditPaidCount(credit.id, previous, false);
    else credit.historicalPaidCount = previous;
  }

  return {
    ensureMonth, getMonthData, readMonthData, getMonthIndex, getRecurringSnapshot,
    getTemplateSnapshot, upsertRecurringRevision, getCreditHistoricalPaidCount,
    getCreditPaidTotal, getCreditRemainingTotal, getCreditDueRef, getCreditLateFee,
    setCreditInstallmentPaid, setCreditPaidCount, getCardOutstandingTotal,
    installmentValue, getCreditInstallmentAmount, saveContract,
  };
}

export const {
  ensureMonth, getMonthData, readMonthData, getMonthIndex, getRecurringSnapshot,
  getTemplateSnapshot, upsertRecurringRevision, getCreditHistoricalPaidCount,
  getCreditPaidTotal, getCreditRemainingTotal, getCreditDueRef, getCreditLateFee,
  setCreditInstallmentPaid, setCreditPaidCount, getCardOutstandingTotal,
  installmentValue, getCreditInstallmentAmount, saveContract,
} = createLogic(app, today, saveState);

export {
  clearPendingChanges, hasPendingChanges, createDefaultState, hydrateState, saveState,
  normalizeImportedState, uid, exportBackup, money, numberValue, clampDay, escapeHtml, splitInstallments,
};
