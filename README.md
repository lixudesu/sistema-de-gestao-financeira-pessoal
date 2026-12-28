# SF Finanças

Organizador financeiro doméstico para celular e computador. Cada pessoa pode criar uma conta com nome e senha e acompanhar sua própria planilha.

## Primeiros passos

Com o Node.js 24, abra um terminal na raiz do projeto e execute os comandos abaixo.

```sh
npm ci
npm run build
npm start
```

Abra [o SF no navegador](http://127.0.0.1:4173). No Windows também é possível usar o inicializador `.bat` do projeto.

1. Informe seu nome e uma senha de 8 a 128 caracteres. Escolha **Criar conta** na primeira visita.
2. Para usar sua planilha em outro aparelho, abra o mesmo servidor e selecione **Entrar**. O nome ignora diferenças entre maiúsculas e minúsculas.
3. Use o mês no topo para escolher o período. No celular, abra o menu pelo botão no canto superior esquerdo.

O servidor guarda as sessões em memória. Entre novamente após uma reinicialização. O cadastro é aberto a quem tiver acesso ao servidor, por isso mantenha o acesso restrito à família.

## Conectar uma IA

O [MCP do SF](mcp/README.md) usa o mesmo servidor da planilha. Entre em **Configurações → Integrações com IA · MCP** e ative apenas na conta desejada. Cada familiar precisa de seu próprio perfil privado no cliente e de sua própria autorização. O endereço pode ser o mesmo para todos.

Comece com leitura. A IA pode consultar a agenda, lançar despesas e extras, registrar baixas e gerenciar os cadastros conforme as permissões. Revise pedidos em **Pendentes**. Uma baixa atualiza a planilha e não realiza pagamentos bancários.

## Como organizar o mês

- **Visão geral** reúne vencimentos e recebimentos. Se uma conta de maio vencer e ficar em aberto, junho mostrará as duas cobranças com datas diferentes. Pagar uma delas mantém a outra como estava. Use os filtros ou selecione um dia no calendário.
- **A receber** organiza valores previstos. Marque o recebimento quando o dinheiro entrar. Em **Dinheiro extra**, registre entradas já recebidas. Cadastre opções em **Configurações → Nova origem** para reutilizá-las. A renda pode variar a cada mês.
- **Gastos avulsos** registra despesas pontuais. **Assinaturas** e **Contas fixas** acompanham as cobranças recorrentes e seus vencimentos.
- **Contas parceladas** divide o total de uma compra entre os meses. Em **Empréstimos**, informe o valor da parcela. Nos dois casos, use **Configurar** para registrar parcelas pagas antes do cadastro e o mês da próxima. O histórico reduz o saldo devedor sem gerar despesas novas no mês.
- **Cartões** agrupa compras por cartão. Escolha a primeira fatura ao lançar uma compra. Registre cada compra em apenas uma seção para evitar duplicidade.
- **Resultado** mostra o mês selecionado ou o intervalo de janeiro até ele. Selecione junho e **Ano até o mês** para ver o primeiro semestre. Selecione dezembro para ver o ano inteiro. Cada cobrança entra uma vez pelo mês de vencimento.

## Dados privados

O servidor cria `dados/` na primeira inicialização. A pasta pode estar vazia antes de criar uma conta.

| Local | Conteúdo |
| --- | --- |
| `dados/accounts/` | Registros de contas com hashes das senhas |
| `dados/users/<id>/data.json` | Planilha, preferências, pedidos e recibos privados da pessoa |
| `dados/mcp-access.json` | Clientes OAuth, autorizações, permissões e hashes de tokens |
| `dados/.env` | Opções locais do servidor, se necessário |

O Git ignora `dados/`, a pasta antiga `save/`, arquivos `.env` e os backups `sf-backup-*.json`. O build do Docker inclui somente arquivos da aplicação. Guarde outros arquivos pessoais dentro de `dados/`. Quem tem acesso aos arquivos do servidor pode ler os dados financeiros.

`npm start` carrega `dados/.env` se o arquivo existir. Por padrão, `SF_HOST` vale `127.0.0.1` e `SF_PORT` vale `4173`. Se precisar definir `SF_DATA_DIR`, use um local privado fora da pasta pública `dist/` e fora do controle de versão.

### Dados de versões anteriores

Abra **Configurações → Importar backup** na conta correta. Escolha um JSON exportado pelo SF ou o antigo `save/data.json`. A importação substitui a planilha da conta em uso. O servidor preserva a pasta antiga e não atribui seus registros automaticamente a ninguém. Valores de salário e extras gravados em meses antigos viram entradas individuais. O salário padrão deixa de ser projetado para meses futuros.

Para levar dados de uma versão usada só no navegador, exporte o JSON pelo endereço em que os dados aparecem. Se outra aba salvar primeiro, exporte suas alterações pendentes antes de usar **Carregar dados do servidor**.

## Docker no Debian

Com Docker Compose disponível, valide a configuração e inicie o serviço quando quiser usar o servidor.

```sh
docker compose config --quiet
docker compose up -d --build
```

O acesso padrão é local em `127.0.0.1:4173`. Para celular, PC e agentes na rede doméstica, siga o [guia de HTTPS na rede](mcp/README.md#rede-doméstica-e-docker). `SF_PUBLIC_PORT` altera a porta publicada e `SF_BIND_ADDRESS` escolhe a interface. Guarde opções privadas em `dados/.env` e use `docker compose --env-file dados/.env up -d --build`.

O Compose grava contas e planilhas em `/data` no volume `sf-financeiro_dados`. Esse volume é separado da pasta local usada por `npm start`. Ele permanece após `docker compose down`. **A opção `-v` apaga o volume e os dados.**

## Desenvolvimento

`npm test` usa duas suítes com dados fictícios em memória ou em uma pasta temporária no projeto. Os testes HTTP iniciam servidores isolados em loopback e validam o isolamento das contas, o fluxo OAuth e o adaptador local.

`npm run dev` e `npm run preview` usam o armazenamento local do navegador por endereço. Para testar contas e sincronização, use `npm run build` seguido de `npm start`.

- `src/ledger.js` monta os lançamentos de cada período. `src/logic.js` trata parcelas, recorrências, importação e sincronização.
- `src/ui.js`, `src/components.js`, `src/forms.js` e `src/events.js` cuidam das telas e interações. `styles.css` define o tema e os ajustes responsivos.
- `server.js` entrega os arquivos compilados e os dados da conta autenticada. `accounts.js` cuida do cadastro e das sessões.
