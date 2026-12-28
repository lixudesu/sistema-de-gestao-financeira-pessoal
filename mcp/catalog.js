import { z } from "zod";

const name = z.string().trim().min(1).max(90);
const money = z.int().min(1).max(99_999_999_999);
const month = z.string().regex(/^(19\d\d|20\d\d|21\d\d|2200)-(0[1-9]|1[0-2])$/);
const date = z.iso.date().refine(s => month.safeParse(s.slice(0, 7)).success);
const day = z.int().min(1).max(31);
const parts = z.int().min(1).max(1200);
const reference = z.string().regex(/^[a-f0-9]{24}$/);
const type = z.enum(["gasto","extra","recebimento","assinatura","conta_fixa","compra","emprestimo","cartao","compra_cartao"]);
const paging = { inicio: z.int().min(0).max(100000).default(0), limite: z.int().min(1).max(50).default(15) };
const filter = {
  mes: month, ate: month.optional(), tipo: type.optional(), nome: name.optional(), categoria: name.optional(),
  situacao: z.enum(["pendente","atrasado","concluido"]).optional(),
};
const payment = { ref: reference, mes: month };
const recurring = { nome: name, inicio: month, dia: day, centavos: money };
const contract = { nome: name, total_centavos: money, parcelas: parts, pagas_antes: z.int().min(0).default(0),
  primeiro_vencimento: month, dia: day };
const cardExpense = { cartao: reference, nome: name, total_centavos: money, parcelas: parts, primeira_fatura: month };
const list = z.enum(["origens","categorias"]);
const actions = new Map();

function define(id, right, description, shape) {
  const schema = z.strictObject(shape);
  actions.set(id, { id, right, description, schema });
}

define("resumo", "read", "Saldo por mês de pagamento e pendências em aberto, inclusive vencidas.", { mes: month });
define("resultado", "read", "Por vencimento. Acumulado inclui janeiro até o mês escolhido.", { mes: month, acumulado: z.boolean().default(false) });
define("lancamentos", "read", "Listar ocorrências por vencimento, no máximo 12 meses. Ref identifica uma ocorrência.", { ...filter, ...paging });
define("agenda", "read", "Vencimentos entre duas datas, com atrasados anteriores opcionais.", {
  de: date, ate: date, incluir_atrasados: z.boolean().default(false), ...paging,
});
define("detalhe", "read", "Detalhar uma ocorrência pela ref e mês de vencimento.", payment);
define("cadastros", "read", "Listar contratos, recorrências e cartões. Ref identifica um cadastro.", {
  tipo: type.optional(), nome: name.optional(), ...paging,
});
define("parcelas", "read", "Detalhar parcelas e saldo de um contrato pela ref de cadastro.", { ref: reference, ...paging });
define("fatura", "read", "Consultar limite e itens da fatura. Use a ref do cartão.", { cartao: reference, mes: month, ...paging });
define("opcoes", "read", "Listar origens de dinheiro extra ou categorias a receber.", { lista: list, ...paging });
define("criar_gasto", "create", "Gasto avulso. Informe se já saiu do saldo.", { nome: name, centavos: money, data: date, pago: z.boolean() });
define("registrar_extra", "create", "Dinheiro extra recebido. Nome é a origem.", { nome: name, centavos: money, data: date });
define("criar_recebimento", "create", "Valor a receber de uma pessoa. Início é a primeira competência.", {
  ...recurring, categoria: name.optional(), descricao: name.optional(), frequencia: z.enum(["unica","mensal","anual"]),
});
define("criar_assinatura", "manage", "Assinatura mensal ou anual.", { ...recurring, frequencia: z.enum(["mensal","anual"]) });
define("criar_conta_fixa", "manage", "Conta mensal. Omitir centavos para valor variável.", { ...recurring, centavos: money.optional() });
define("criar_compra", "manage", "Compra parcelada. Primeiro vencimento após as parcelas históricas.", contract);
define("criar_emprestimo", "manage", "Empréstimo com valor original e valor individual da parcela.", { ...contract, parcela_centavos: money });
define("criar_cartao", "manage", "Cadastrar apelido, limite e dia de vencimento do cartão.", { nome: name, limite_centavos: money, dia: day });
define("compra_cartao", "manage", "Compra na fatura de um cartão cadastrado.", cardExpense);
define("editar_avulso", "update", "Corrigir nome, dia e valor de gasto ou dinheiro extra no mesmo mês.", { ...payment, nome: name, centavos: money, dia: day });
define("editar_recorrencia", "manage", "Ref de cadastro. Alterar desta competência em diante mantendo a frequência.", {
  ref: reference, mes: month, nome: name, dia: day, centavos: money, categoria: name.optional(), descricao: name.optional(),
});
define("valor_do_mes", "update", "Alterar só uma ocorrência de conta fixa.", { ...payment, centavos: money });
define("encerrar_recorrencia", "manage", "Ref do cadastro. Encerrar a partir do mês indicado, inclusive.", payment);
define("editar_contrato", "manage", "Atualizar compra parcelada ou empréstimo pela ref do cadastro. Para empréstimo informe parcela_centavos.", {
  ref: reference, ...contract, pagas_antes: z.int().min(0), parcela_centavos: money.optional(),
});
define("editar_cartao", "manage", "Alterar cadastro de cartão.", { ref: reference, nome: name, dia: day, limite_centavos: money });
define("editar_compra_cartao", "manage", "Alterar compra pela ref de cadastro.", { ref: reference, ...cardExpense });
define("reagendar_parcela", "update", "Mudar só a competência de uma parcela de compra ou empréstimo pela ref da ocorrência.", { ...payment, novo_mes: month });
define("registrar_pagamento", "update", "Baixar despesa no SF. Ref e mes são do vencimento. Para conta variável informe valor_centavos.", {
  ...payment, pago_em: month, acrescimo_centavos: money.optional(), valor_centavos: money.optional(),
});
define("registrar_recebimento", "update", "Marcar A receber como recebido.", { ...payment, recebido_em: month });
define("desfazer_baixa", "update", "Desfazer pagamento ou recebimento desta ocorrência.", payment);
define("adicionar_opcao", "manage", "Adicionar uma origem ou categoria.", { lista: list, nome: name });
define("remover_opcao", "delete", "Remover opção preservando lançamentos existentes.", { lista: list, nome: name });
define("excluir", "delete", "Excluir avulso pela ref da ocorrência e mes, ou cadastro inteiro pela ref do cadastro e todos=true.", {
  ref: reference, mes: month.optional(), todos: z.literal(true).optional(),
});
define("exportar", "export", "Solicitar download autenticado no SF em Configurações. Máximo de 12 meses.", {
  ...filter, formato: z.enum(["csv","json"]),
});

export function catalog(rights, search = "", exact = "") {
  if (exact) {
    const item = operation(rights, exact);
    return { nome: exact, descricao: item.description, permissao: item.right, parametros: z.toJSONSchema(item.schema) };
  }
  const normalize = value => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return [...actions.values()].filter(item => rights.includes(item.right) &&
    normalize(item.id + " " + item.description).includes(normalize(search)))
    .map(item => [item.id, item.right, item.description]);
}

export class Problem extends Error {}
export function requireThat(value, message) {
  if (!value) throw new Problem(message);
}

export function operation(rights, id) {
  const item = actions.get(id);
  requireThat(item && rights.includes(item.right), "Operação ausente ou sem autorização.");
  return item;
}

export const call = z.strictObject({ operacao: z.string().min(1).max(60), parametros: z.record(z.string(), z.unknown()) });
export function parse(grant, input, reading) {
  const item = operation(grant.rights, input.operacao);
  requireThat((item.right === "read") === reading, "Confira se a operação é uma consulta ou alteração.");
  const parsed = item.schema.safeParse(input.parametros);
  requireThat(parsed.success, "Parâmetros inválidos. Consulte o catálogo pelo nome exato da operação.");
  return { ...input, parametros: parsed.data, right: item.right };
}
