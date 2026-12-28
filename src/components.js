import {
  LayoutDashboard, CalendarDays, CalendarClock, Repeat2, Landmark, ShoppingBag, CreditCard,
  ArrowDownLeft, ArrowUpRight, Wallet, Clock3, ChartColumn, Settings2, ChevronLeft, ChevronRight,
  Plus, X, Check, Menu, LogOut, ReceiptText, Pencil, Trash2, SlidersHorizontal, Undo2, Coins,
  ChevronDown, Download, Upload, UserRound, KeyRound, Database,
} from "lucide";
import { escapeHtml as esc } from "./logic.js";
import { monthShort } from "./context.js";

const icons = {
  dashboard: LayoutDashboard, calendar: CalendarDays, template: CalendarClock, subscription: Repeat2,
  credit: Landmark, purchase: ShoppingBag, card: CreditCard, charge: ArrowDownLeft, expense: ArrowUpRight,
  wallet: Wallet, pending: Clock3, result: ChartColumn, settings: Settings2, previous: ChevronLeft,
  next: ChevronRight, add: Plus, close: X, check: Check, menu: Menu, exit: LogOut, bill: ReceiptText,
  edit: Pencil, delete: Trash2, configure: SlidersHorizontal, undo: Undo2, extra: Coins, down: ChevronDown,
  export: Download, import: Upload, user: UserRound, password: KeyRound, data: Database,
};

export const labels = {
  dashboard: "Visão geral", charge: "A receber", extra: "Dinheiro extra", bill: "Gastos avulsos",
  subscription: "Assinaturas", template: "Contas fixas", purchase: "Contas parceladas",
  credit: "Empréstimos", card: "Cartões", result: "Resultado", settings: "Configurações",
};

const renderedIcons = new Map();

export function icon(name, size = 18) {
  const id = name + size;
  if (renderedIcons.has(id)) return renderedIcons.get(id);
  const paths = icons[name][2].map(([tag, attributes]) => {
    const properties = Object.entries(attributes).map(([key, value]) => `${key}="${value}"`).join(" ");
    return `<${tag} ${properties}/>`;
  });
  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.join("")}</svg>`;
  renderedIcons.set(id, svg);
  return svg;
}

export function action(name, label, symbol, key = "", style = "secondary") {
  return `<button type="button" class="${style}" data-action="${name}" data-key="${esc(key)}"
    aria-label="${esc(label)}" title="${esc(label)}">${symbol ? icon(symbol, 16) : ""}
    ${style.includes("icon") ? "" : esc(label)}</button>`;
}

export function option(value, label, selected) {
  return `<option value="${esc(value)}" ${String(value) === String(selected) ? "selected" : ""}>${esc(label)}</option>`;
}

export function dateLabel(row) {
  return `${String(row.day).padStart(2, "0")} ${monthShort[row.month].toLowerCase()}. ${row.year}`;
}

export function empty(text) {
  return `<p class="empty">${esc(text)}</p>`;
}
