# Plano de implementação do MCP do SF Finanças

**Objetivo** — permitir que cada pessoa consulte e atualize sua planilha pela IA que escolher. A primeira validação será com a Umi em uma rede doméstica. Cada instalação do SF terá seu próprio servidor e suas próprias contas. A integração será opcional e usará o protocolo MCP padrão.

**Primeira entrega utilizável** — conectar um perfil da Umi, perguntar quais contas vencem nesta semana e conferir os mesmos valores no SF. A entrega seguinte inclui o primeiro gasto registrado por conversa.

**Escopo do plano** — os nomes de ferramentas, as permissões e as opções de instalação abaixo são propostas para a implementação.

## 1. Conexão pelo SF

1. A pessoa entra em **Configurações → Integrações → MCP** e escolhe **Conectar uma IA**. O recurso começa desativado.
2. A tela mostra o endereço configurado da instalação, por exemplo `https://sf.exemplo.org/mcp`, com **Copiar endereço**, **Como instalar** e **Testar conexão**. Oferecer configuração de exemplo para download apenas nos formatos suportados pelo cliente. URL e exemplos ficam livres de segredos.
3. A pessoa adiciona o servidor no cliente MCP. No navegador, entra no SF e confere a conta, o nome do cliente e as permissões solicitadas. O SF emite uma autorização individual pelo fluxo OAuth.
4. O cliente consulta `minha_conta`. A resposta traz o identificador estável da conta, o nome atual, a moeda, o fuso e as permissões efetivas. O painel indica separadamente se o servidor está disponível, se o login foi autorizado e se a primeira consulta funcionou.
5. **Conexões ativas** mostra cliente, conta, permissões, validade e último uso. A pessoa pode reduzir o acesso ou revogá-lo. Para ampliar o acesso, pedir nova autorização. Trocar a senha revoga as conexões e propostas pendentes. Mudar o nome conserva o vínculo pelo identificador da conta.

## 2. Instalação e compatibilidade

- **Servidor** — implementar em `mcp/` no repositório do SF, com o SDK oficial de TypeScript para Node, transporte Streamable HTTP e rota `/mcp` no mesmo servidor da interface. O Docker Compose existente deve iniciar o SF com a integração disponível para ativação. O modo de desenvolvimento que usa somente o armazenamento do navegador fica fora desse fluxo.
- **Rede doméstica** — usar um endereço estável acessível pelo cliente e pelo navegador que autoriza o login. Prever HTTPS com certificado confiável na rede e endereço de retorno autorizado. Permitir HTTP em loopback para desenvolvimento. Validar o domínio e a origem. A URL externa vem da configuração da instalação.
- **Umi** — cadastrar uma integração e um perfil por conta. Validar a descoberta real das ferramentas, o transporte, o login e o vínculo de identidade em Capacidades → MCPs. Se a versão instalada exigir um manifesto ou adaptador para perfis, entregar esse componente opcional junto às instruções da Umi. Manter a lógica financeira no SF.
- **Outros clientes** — documentar conexão direta por URL e OAuth. Validar com um segundo cliente independente. Se algum cliente exigir `stdio`, avaliar um adaptador local para o mesmo servidor após testar essa necessidade.
- **Nuvem** — etapa opcional. Verificar se o cliente e o plano aceitam ferramentas de escrita. Para ChatGPT, testar HTTPS ou túnel MCP compatível, incluindo alcance do serviço OAuth pelo navegador e pelo cliente. A tela de configuração deve dizer quando um endereço só funciona na rede local.
- **GitHub** — distribuir código, documentação e exemplos com valores fictícios. A instalação cria dados privados em `dados/` ou no volume `/data` do Docker. Manter autorizações, chaves, histórico de ações e configurações locais fora do Git, da imagem e dos backups financeiros exportados. Testar a instalação com um clone limpo em uma máquina sem Umi.

## 3. Ferramentas e regras financeiras

| Área | O que a IA poderá fazer |
| --- | --- |
| Resumo e Resultado | Consultar saldo, pagamentos, despesas, entradas, atrasos e previsão. Consultar o mês ou o acumulado de janeiro até o mês escolhido. |
| Agenda e lançamentos | Listar por período, situação, tipo, categoria ou pessoa. Abrir o detalhe de uma ocorrência pelo identificador. |
| Gastos avulsos e dinheiro extra | Criar, corrigir e excluir registros. Informar data, valor, origem e situação compatíveis com a tela. |
| A receber | Cadastrar pessoa, categoria, descrição, valor, frequência e vencimento. Marcar como recebido e desfazer. |
| Assinaturas e contas fixas | Criar cobranças mensais e anuais conforme o tipo, editar a recorrência, definir um valor específico no mês e encerrar a partir de uma competência. |
| Contas parceladas e empréstimos | Criar contratos com histórico, consultar total pago e restante, editar o mês de uma parcela, registrar pagamento, acréscimo e estorno do registro. |
| Cartões | Consultar limite e fatura, cadastrar cartões e compras, editar parcelas e registrar a quitação dos itens da fatura. |
| Origens e categorias | Listar, criar e remover opções preservando os lançamentos anteriores. |
| Relatórios | Gerar CSV ou JSON filtrado com autorização de exportação. Permitir download autenticado no SF quando o cliente não aceitar anexos. |

**Contrato das ferramentas**

- Usar nomes claros por ação, como `consultar_resumo`, `listar_lancamentos`, `criar_gasto`, `registrar_extra`, `criar_recebimento`, `registrar_pagamento` e `reagendar_parcela`. Publicar parâmetros, exemplos, limites e indicação de leitura ou escrita. Validar todas as entradas no servidor.
- Usar valores em centavos e moeda BRL, datas `AAAA-MM-DD` e competências `AAAA-MM`. Resolver “hoje” e “mês passado” pelo fuso da instalação. Informar a data final e o critério de cálculo na resposta.
- Identificar ocorrências por conta autorizada, tipo, ID estável do cadastro e competência original ou número da parcela. A IA recebe uma referência opaca. A ordem visual da lista pode mudar a qualquer momento.
- Ao encontrar duas cobranças de internet em aberto, mostrar datas e valores e pedir qual delas registrar. Para recorrências, explicitar se a alteração vale só para uma ocorrência ou a partir de um mês. Preservar o histórico.
- Registrar pagamento significa atualizar a planilha. Transferências bancárias, alteração de credenciais, acesso a arquivos arbitrários, importação integral e exclusão da conta ficam fora do catálogo.

## 4. Controle de acesso e gravação

| Permissão | Comportamento proposto |
| --- | --- |
| Consultar | Padrão inicial. Devolver só os campos pedidos, com paginação e limite por consulta. |
| Lançar | Criar despesas, entradas e recebimentos. O titular pode permitir registro direto de lançamentos simples por conexão. |
| Atualizar | Editar registros, dar baixa, desfazer baixa e ajustar parcelas. Mostrar a mudança antes de gravar. |
| Gerenciar | Criar e modificar recorrências, contratos, cartões, origens e categorias. Confirmar os efeitos futuros. |
| Excluir e exportar | Permissões independentes. Exigir aprovação explícita no SF para exclusões, operações em lote e exportações amplas. |

1. Usar OAuth com PKCE e biblioteca mantida, vincular a autorização à conta SF autenticada e validar emissor, destinatário, validade e permissões em cada chamada. A identidade vem da autorização. Proibir a seleção de outra conta por parâmetro. Aplicar expiração, rotação e revogação de credenciais.
2. Para ações que exigem aprovação, criar uma proposta com prazo curto, resumo do antes e depois, valor, datas, conta, cliente e revisão. Exibir em **Configurações → MCP → Pendentes**. Só o usuário autenticado no SF pode aprovar. A IA pode consultar o resultado. Uma proposta expirada, alterada ou revogada perde validade.
3. Ao gravar, validar novamente a conta, o alvo e a revisão. Salvar uma chave única da operação com seu resultado para que uma repetição após falha de rede devolva o recibo original. Se o conteúdo mudar com a mesma chave, rejeitar. Garantir consistência entre recibo e gravação mesmo ao reiniciar.
4. Registrar data, conexão, ação, alvo e resultado em histórico privado por usuário. Omitir credenciais, conteúdo integral da planilha e texto livre desnecessário. Tratar nomes e descrições dos lançamentos como dados.
5. Atualizar a tela aberta quando a versão da planilha mudar. Se houver edição pendente, sinalizar conflito e preservar o rascunho.

## 5. Sequência de entrega

| Etapa | Implementação | Critério para avançar |
| --- | --- | --- |
| 1. Base compartilhada | Extrair as regras de `src/logic.js`, `src/ledger.js` e `src/forms.js` que dependem de `app.state`, do mês da tela ou do navegador. Passar explicitamente estado, período e data de referência. Reaproveitar a gravação por revisão de `server.js`. | A interface e o servidor dão os mesmos centavos para os mesmos dados. Duas contas simultâneas ficam isoladas. |
| 2. Conexão e leitura | Adicionar `mcp/`, autorização, tela de conexão, identidade, consultas e filtros. Atualizar Dockerfile e a lista permitida em `.dockerignore`. | Conectar a Umi, confirmar o titular, consultar um mês e revogar o acesso. Repetir a consulta com outro cliente MCP. |
| 3. Lançamentos | Implementar permissões, propostas, recibos, gastos avulsos, extras, A receber, categorias e origens. | Criar um gasto e uma entrada, recarregar o SF e verificar o saldo. Repetir a chamada com a mesma chave e comprovar que existe um único registro. |
| 4. Recorrências e contratos | Implementar contas fixas, assinaturas, cartões, empréstimos, parcelas, baixas e correções. | Reagendar uma parcela preserva todas as outras. Quitar a conta atrasada mantém a cobrança atual aberta. |
| 5. Relatórios e instalação | Finalizar exportações, histórico, conflitos, guia de instalação, exemplos e validação do pacote público. | Em instalação limpa, criar duas contas, testar acesso cruzado negado, editar pelo celular e pela IA e reiniciar o servidor. Conferir a exclusão dos dados privados no Git e na imagem. |

## 6. Cenário de aceite com dados fictícios

1. “Registre R$ 42,90 de mercado pagos hoje e R$ 150 de freelance.” A diferença no saldo deve ser de **R$ 107,10**.
2. “A Ana me deve R$ 17,50 todo dia 28 por uma assinatura dividida.” Cadastrar em **A receber** com a categoria correta. Somar ao saldo quando o recebimento for registrado.
3. “Marque a internet de maio como paga em junho.” Manter a cobrança de junho pendente e contar a saída de caixa uma vez em junho.
4. “Passe a terceira parcela da cadeira de fevereiro para março.” Conferir o calendário, o valor restante e o Resultado por vencimento. Testar fevereiro com 28 e 29 dias.
5. “Mostre o acumulado até junho e exporte o CSV.” Conferir janeiro a junho, excluir julho e validar a autorização de download.
6. Revogar o perfil durante uma proposta. A tentativa de aprovação deve falhar e a planilha deve conservar a versão anterior.

## Referências para a implementação

- [Transporte HTTP e stdio do MCP](https://modelcontextprotocol.io/specification/latest/basic/transports)
- [Autorização do MCP](https://modelcontextprotocol.io/specification/latest/basic/authorization)
- [Configuração de clientes MCP no Codex](https://developers.openai.com/codex/mcp/)
- [Conexões MCP no ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
- [Conexão privada com Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
