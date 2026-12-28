import { test } from "node:test";
import assert from "node:assert/strict";
import { finance } from "../mcp/finance.js";
import { parse } from "../mcp/catalog.js";
import { scopes } from "../mcp/access.js";

function plan() {
  let state;
  function run(operacao, parametros, read) {
    const op = parse({ rights: scopes }, { operacao, parametros }, read);
    const engine = finance("teste", state, "2026-07-10");
    if (read) return engine.query(op);
    engine.change(op);
    state = JSON.parse(JSON.stringify(engine.state));
  }
  return {
    query: (op, args) => run(op, args, true),
    change: (op, args) => run(op, args, false),
    rows: (mes, tipo) => run("lancamentos", { mes, tipo }, true).itens,
    first: tipo => run("cadastros", { tipo }, true).itens[0],
  };
}

test("Recorrências separam vencimento e caixa, preservam histórico e aplicam o último dia do mês", () => {
  const { change, rows, query, first } = plan();
  const may = "2026-05", mes = "2026-06";
  const service = { nome: "Internet", inicio: may, dia: 31, centavos: 9990 };
  change("criar_conta_fixa", service);
  const ref = first("conta_fixa").ref;
  assert.equal(first("conta_fixa").inicio, may);
  const [m, j] = query("lancamentos", { mes: may, ate: mes }).itens;
  assert.notEqual(m.ref, j.ref);
  assert.equal(j.vencimento, "2026-06-30");
  assert.throws(() => change("registrar_pagamento", { mes, ref: m.ref, pago_em: mes }));
  change("registrar_pagamento", { mes: may, ref: m.ref, pago_em: mes });
  assert.equal(query("resumo", { mes: may }).pagamentos, 0);
  assert.equal(query("resumo", { mes }).pagamentos, 9990);
  assert.equal(query("resultado", { mes }).pagamentos, 0);
  assert.equal(query("resultado", { mes, acumulado: true }).despesas, 19980);
  assert.equal(rows(mes)[0].situacao, "atrasado");
  assert.throws(() => change("encerrar_recorrencia", { ref, mes: may }));
  change("editar_recorrencia", { ref, mes, nome: "Internet nova", dia: 15, centavos: 10000 });
  assert.equal(rows(may)[0].nome, "Internet");
  assert.equal(rows(mes)[0].centavos, 10000);
  change("valor_do_mes", { ref: j.ref, mes, centavos: 5000 });
  assert.equal(rows(mes)[0].centavos, 5000);
  assert.equal(rows("2026-07")[0].centavos, 10000);
  change("encerrar_recorrencia", { ref, mes: "2026-07" });
  assert.equal(rows("2026-07").length, 0);
  change("criar_assinatura", { ...service, inicio: "2024-02", frequencia: "anual" });
  assert.equal(rows("2024-02")[0].vencimento, "2024-02-29");
  assert.equal(rows("2025-02")[0].vencimento, "2025-02-28");
  assert.equal(query("agenda", { de: "2025-02-01", ate: "2025-02-28" }).total, 1);
  change("criar_conta_fixa", { nome: "Luz", inicio: mes, dia: 2 });
  const variable = rows(mes).find(r => r.nome === "Luz");
  assert.equal(variable.centavos, null);
  change("registrar_pagamento", { ref: variable.ref, mes, pago_em: mes, valor_centavos: 1234, acrescimo_centavos: 10 });
  assert.equal(query("detalhe", { ref: variable.ref, mes }).centavos, 1244);
});

test("Recebimentos, origens, correções, exclusão e estorno", () => {
  const { change, rows, query } = plan();
  const mes = "2026-06";
  const option = { nome: "Curso", lista: "categorias" };
  change("adicionar_opcao", option);
  assert.equal(query("opcoes", { lista: "categorias" }).itens[0], option.nome);
  change("criar_recebimento", { nome: "Ana", inicio: mes, dia: 28, centavos: 1750,
    categoria: "Assinatura dividida", frequencia: "mensal" });
  change("remover_opcao", option);
  const { ref } = rows(mes)[0];
  assert.equal(query("resumo", { mes }).a_receber, 1750);
  change("registrar_recebimento", { ref, mes, recebido_em: mes });
  assert.equal(query("resumo", { mes }).saldo, 1750);
  change("desfazer_baixa", { ref, mes });
  assert.equal(query("resumo", { mes }).saldo, 0);
  change("criar_gasto", { data: mes + "-01", nome: "Viagem", centavos: 200, pago: false });
  const item = { mes, ref: rows(mes, "gasto")[0].ref };
  change("editar_avulso", { ...item, nome: "Ônibus", dia: 2, centavos: 400 });
  change("registrar_pagamento", { ...item, pago_em: mes });
  assert.equal(query("resumo", { mes }).saldo, -400);
  change("excluir", item);
  assert.equal(rows(mes, "gasto").length, 0);
});

test("Parcelas históricas, reagendamento individual, centavos, cartão e fatura", () => {
  const { change, rows, query, first } = plan();
  const mes = "2026-02";
  const contract = { nome: "Cadeira", total_centavos: 10000, primeiro_vencimento: "2025-12", dia: 31, parcelas: 3 };
  change("criar_compra", contract);
  const ref = first("compra").ref;
  const parts = () => query("parcelas", { ref });
  assert.equal(parts().itens.reduce((sum, it) => sum + it.centavos, 0), 10000);
  const third = parts().itens[2];
  assert.equal(third.vencimento, "2026-02-28");
  change("reagendar_parcela", { ref: third.ref, mes, novo_mes: "2026-03" });
  assert.equal(rows(mes).length, 0);
  assert.equal(rows("2026-03")[0].ref, third.ref);
  assert.equal(parts().restante_centavos, 10000);
  change("criar_emprestimo", { ...contract, nome: "Crédito", parcela_centavos: 4000, pagas_antes: 2 });
  const loan = first("emprestimo");
  assert.equal(loan.restante_centavos, 4000);
  change("editar_contrato", { ...contract, ref: loan.ref, parcela_centavos: 4500, pagas_antes: 2 });
  assert.equal(first("emprestimo").restante_centavos, 4500);
  const bank = { nome: "Cartão", limite_centavos: 50000, dia: 31 };
  change("criar_cartao", bank);
  const cartao = first("cartao").ref;
  change("editar_cartao", { ...bank, ref: cartao, dia: 15 });
  const purchase = { cartao, nome: "Livros", total_centavos: 2001, parcelas: 2, primeira_fatura: mes };
  change("compra_cartao", purchase);
  assert.equal(first("cartao").disponivel_centavos, 47999);
  change("editar_compra_cartao", { ...purchase, ref: first("compra_cartao").ref, total_centavos: 3000 });
  const bill = query("fatura", { cartao, mes }).itens[0];
  assert.equal(bill.vencimento, "2026-02-15");
  change("registrar_pagamento", { ref: bill.ref, mes, pago_em: mes });
  assert.equal(first("cartao").disponivel_centavos, 48500);
  assert.throws(() => change("excluir", { ref: cartao, todos: true }));
});
test("Baixas antecipadas entram no caixa uma vez e mantêm a data de vencimento", () => {
  const { change, rows, query, first } = plan();
  const mes = "2026-06", antes = "2026-05";
  change("criar_gasto", { data: mes + "-02", nome: "Bilhete", centavos: 300, pago: false });
  change("criar_conta_fixa", { inicio: mes, dia: 2, nome: "Aluguel", centavos: 50000 });
  change("criar_cartao", { nome: "Cartão", limite_centavos: 30000, dia: 10 });
  change("compra_cartao", { cartao: first("cartao").ref, nome: "Curso", total_centavos: 5000, parcelas: 1, primeira_fatura: mes });
  for (const row of rows(mes)) change("registrar_pagamento", { ref: row.ref, mes, pago_em: antes });
  assert.equal(query("resumo", { mes: antes }).pagamentos, 55300);
  assert.equal(query("resumo", { mes }).pagamentos, 0);
  assert.equal(query("resultado", { mes }).pagamentos, 55300);
  assert.equal(rows(antes).length, 0);
});
