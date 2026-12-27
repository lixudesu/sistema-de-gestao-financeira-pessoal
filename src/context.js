export const STORAGE_KEY = "sf-financeiro-v1";

export const monthNames = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

export const monthShort = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
export const weekdayShort = ["D", "S", "T", "Q", "Q", "S", "S"];
export const today = new Date();
export const app = {
  selectedYear: today.getFullYear(),
  selectedMonth: today.getMonth(),
  activeView: "dashboard",
  filter: "all",
  resultPeriod: "month",
  day: null,
  state: null,
};
