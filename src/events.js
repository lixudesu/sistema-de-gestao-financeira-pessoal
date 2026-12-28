import { app } from "./context.js";
import { saveState, createDefaultState, normalizeImportedState, exportBackup } from "./logic.js";
import { period, selectedIndex } from "./ledger.js";
import { rows, render } from "./ui.js";
import { choosePeriod, chooseEntry, editEntry, payment, details } from "./forms.js";
import { addChoice, removeChoice, editProfile } from "./preferences.js";

const editor = document.querySelector("#editor");
const menu = document.querySelector("#menu");
const backup = document.querySelector("#backup");

function showMenu(visible) {
  document.body.classList.toggle("menu-open", visible);
  menu.setAttribute("aria-expanded", String(visible));
  document.querySelector("#shade").hidden = !visible;
}

function refresh() {
  app.category = "";
  app.filter = "all";
  app.kind = "";
  app.day = null;
  render();
}

function changePeriod(offset) {
  const { year, month } = period(selectedIndex() + offset);
  if (year < 1900 || year > 2200) return;
  app.selectedYear = year;
  app.selectedMonth = month;
  refresh();
}

const actions = {
  view(key) {
    app.activeView = key;
    showMenu(false);
    refresh();
    window.scrollTo(0, 0);
  },
  previous: () => changePeriod(-1),
  next: () => changePeriod(1),
  period: choosePeriod,
  calendar() {
    app.calendarOpen = !app.calendarOpen;
    render();
  },
  day(key) {
    const day = Number(key);
    app.day = app.day === day || !day ? null : day;
    app.filter = "all";
    app.kind = "";
    render();
    if (app.day && matchMedia("(max-width: 850px)").matches) document.querySelector(".dashboard .panel").scrollIntoView();
  },
  new: key => editEntry(key),
  more: chooseEntry,
  "new-card-expense": key => editEntry("cardExpense", null, Number(key)),
  close: () => editor.close(),
  pay: key => payment(rows[key]),
  "row-edit"(key) {
    const row = rows[key];
    const kind = row.kind === "card" ? "cardExpense" : row.kind;
    editEntry(kind, row.item, 0, row);
  },
  edit(key) {
    const kind = app.activeView;
    const items = kind === "card" ? app.state.creditCards : app.state[kind + "s"];
    editEntry(kind, items[key]);
  },
  configure(key) {
    const credit = app.state.credits[key];
    editEntry(credit.type === "purchase" ? "purchase" : "credit", credit);
  },
  details: key => details(app.state.credits[key]),
  "edit-card-expense": key => editEntry("cardExpense", app.state.cardExpenses[key]),
  profile: editProfile,
  "add-choice": addChoice,
  "remove-choice": removeChoice,
  "expand-list"(key) {
    if (app.expandedLists.has(key)) app.expandedLists.delete(key);
    else app.expandedLists.add(key);
    render();
  },
  report(key) {
    app.resultPeriod = key;
    refresh();
  },
  export: exportBackup,
  import: () => backup.click(),
  reset() {
    if (!window.confirm("Apagar todos os lançamentos e preferências desta conta?")) return;
    app.state = createDefaultState();
    saveState();
    refresh();
  },
};

export function bindEvents() {
  menu.onclick = () => showMenu(true);
  document.querySelector("#shade").onclick = () => showMenu(false);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.body.classList.contains("menu-open")) {
      showMenu(false);
      menu.focus();
    }
  });
  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (button) actions[button.dataset.action]?.(button.dataset.key);
  });
  document.querySelector("#content").onchange = event => {
    if (event.target.id === "status-filter") app.filter = event.target.value;
    else if (event.target.id === "category-filter") app.category = event.target.value;
    else if (event.target.id === "kind-filter") app.kind = event.target.value;
    else return;
    render();
  };
  backup.onchange = async () => {
    const file = backup.files[0];
    if (!file) return;
    try {
      const next = normalizeImportedState(JSON.parse(await file.text()));
      if (!window.confirm("Substituir os dados desta planilha pelo arquivo selecionado?")) return;
      const previous = app.state;
      app.state = next;
      try {
        refresh();
      } catch (error) {
        app.state = previous;
        refresh();
        throw error;
      }
      saveState();
    } catch {
      window.alert("Não foi possível importar. Selecione um backup JSON do SF.");
    } finally {
      backup.value = "";
    }
  };
}
