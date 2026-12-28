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
export const lists = {
  extraTypes: {
    title: "Dinheiro extra", icon: "extra", add: "Nova origem", label: "Origem", plural: "origens",
    defaults: ["Freelance", "Venda", "Comissão", "Bônus", "Cashback", "Presente"],
    suggestions: ["Hora extra", "Serviço eventual", "Aluguel", "Premiação", "Gorjeta", "Rendimentos", "Bico", "Artesanato"],
  },
  chargeTypes: {
    title: "A receber", icon: "charge", add: "Nova categoria", label: "Categoria", plural: "categorias",
    defaults: ["Assinatura dividida", "Empréstimo a amigo", "Reembolso", "Conta dividida", "Venda a prazo", "Serviço prestado"],
    suggestions: ["Aluguel dividido", "Compra em grupo", "Viagem", "Transporte", "Restaurante", "Compra no meu cartão", "Mercado", "Ingresso"],
  },
};

export function nameKey(value) {
  return value.trim().normalize("NFKC").toLocaleLowerCase("pt-BR");
}

export const app = {
  account: null,
  expandedLists: new Set(),
  category: "",
  selectedYear: today.getFullYear(),
  selectedMonth: today.getMonth(),
  activeView: "dashboard",
  filter: "all",
  resultPeriod: "month",
  day: null,
  state: null,
};
