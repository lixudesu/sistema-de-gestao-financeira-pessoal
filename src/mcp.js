import { app } from "./context.js";
import { escapeHtml as esc, money, refreshRemote } from "./logic.js";
import { render } from "./ui.js";
import { action } from "./components.js";
import "./mcp.css";

const rights = {
  read: "Consultar a planilha", create: "Lançar gastos, extras e valores a receber",
  update: "Editar avulsos, ajustar parcelas e registrar baixas", manage: "Gerenciar recorrências, contratos, cartões e listas",
  delete: "Excluir registros", export: "Solicitar exportações",
};
const date = ms => new Date(ms).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
const label = value => esc(value.replaceAll("_", " "));
const button = (key, title, id = "", style = "") =>
  `<button type="button" class="${style}" data-mcp="${key}" data-id="${esc(id)}">${title}</button>`;
const dialog = document.getElementById("editor");

async function api(body, path = "") {
  const res = await fetch("/api/mcp" + path, {
    method: body ? "POST" : "GET", headers: { "X-SF-Account": app.account.id, "Content-Type": "application/json" },
    body: body && JSON.stringify(body), cache: "no-store",
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.error || (res.status === 401 ? "Entre novamente na sua conta." : "Não foi possível conectar ao SF."));
  }
  return path.startsWith("/download") ? res.blob() : res.json();
}

function download(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function modal(title, content) {
  dialog.innerHTML = `<form class="mcp-form"><div class="panel-title"><h2 id="editor-title">${title}</h2>
    ${action("close", "Fechar", "close", "", "icon")}</div>${content}<p role="alert"></p></form>`;
  const form = dialog.querySelector("form");
  if (!dialog.open) {
    dialog.addEventListener("close", () => { if (!dialog.open && dialog.querySelector(".mcp-form")) dialog.replaceChildren(); }, { once: true });
    dialog.showModal();
  }
  dialog.scrollTop = 0;
  return form;
}

function showToken(token) {
  const form = modal("Copie seu token", `<p>Este token aparece uma única vez. Guarde no campo de segredo do cliente. Nunca envie na conversa com a IA.</p>
    <input readonly aria-label="Token da conexão" autocomplete="off"><footer>${action("close", "Concluir")}
    <button class="primary">Copiar token</button></footer>`);
  form.querySelector("input").value = token;
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      await navigator.clipboard.writeText(token);
      form.querySelector(".primary").textContent = "Copiado";
    } catch { form.querySelector("input").select(); }
  };
}

function settings(mode, client, ticket, refresh) {
  const reduce = mode === "reduce", oauth = mode === "consent";
  const list = client?.allowed || client?.rights || Object.keys(rights);
  const form = modal(reduce ? "Reduzir permissões" : oauth ? "Autorizar cliente" : "Criar token",
    `<p>Conta <strong>${esc(app.account.name)}</strong> · Acesso por até 30 dias</p>
    ${client ? `<strong>${esc(client.name)}</strong>` : '<label>Nome do cliente<input name="name" required maxlength="80" placeholder="Ex. Assistente pessoal"></label>'}
    ${oauth ? `<p>Confira o endereço de retorno. O nome é informado pelo próprio cliente.</p><code>${esc(client.callback)}</code>` : ""}
    ${list.map(key => `<label><input type="checkbox" name="rights" value="${key}" ${key === "read" ? "checked disabled" : reduce ? "checked" : ""}> ${rights[key]}</label>`).join("")}
    ${list.includes("create") && (!reduce || client.direct) ? `<label hidden><input type="checkbox" name="direct" ${reduce ? "checked" : ""}> Salvar lançamentos simples sem revisão</label>` : ""}
    <p>As demais alterações exigem aprovação no SF. As consultas podem enviar dados financeiros ao serviço que você conectar.</p>
    <footer>${action("close", "Cancelar")}<button class="primary">${reduce ? "Salvar" : oauth ? "Autorizar" : "Gerar token"}</button></footer>`);
  const update = () => {
    if (form.elements.direct) form.elements.direct.parentElement.hidden = !form.querySelector('[value="create"]').checked;
  };
  form.onchange = update;
  update();
  form.onsubmit = async e => {
    e.preventDefault();
    const data = new FormData(form);
    const submit = form.querySelector(".primary");
    submit.disabled = true;
    try {
      const result = await api({ action: mode, ticket, allow: true, id: client?.id, name: data.get("name"),
        rights: ["read", ...data.getAll("rights")], direct: data.has("direct") && data.getAll("rights").includes("create") });
      if (result.redirect) return location.replace(result.redirect);
      if (result.token && form.isConnected && dialog.open) showToken(result.token);
      else if (form.isConnected) dialog.close();
      await refresh();
    } catch (error) { form.querySelector('[role="alert"]').textContent = error.message; }
    finally { submit.disabled = false; }
  };
}

function fields(obj) {
  return Object.entries(obj || {}).filter(([key]) => !["ref", "cartao"].includes(key)).map(([k,v]) => {
    const value = v == null ? "—" : /centavos$/.test(k) ? money(v / 100) :
      typeof v === "boolean" ? (v ? "sim" : "não") : esc(String(v));
    return `<div><dt>${label(k.replace(/_?centavos$/, "") || "valor")}</dt><dd>${value}</dd></div>`;
  }).join("");
}

function proposal(r) {
  return `<article class="mcp-review"><strong>${esc(r.client)} · até ${date(r.until)}</strong>
    ${r.changes.map(c => `<h3>${label(c.operacao)}</h3>
      ${c.antes ? `<small>Antes</small><dl>${fields(c.antes)}</dl>` : ""}
      <small>${c.right === "delete" ? "Excluir" : "Solicitação"}</small><dl>${fields(c.parametros)}</dl>
      ${c.parametros.todos ? "<strong>Inclui todas as ocorrências e o histórico deste cadastro.</strong>" : ""}`).join("")}
    <div class="buttons">${button("reject","Recusar",r.id)}${button("approve","Aprovar",r.id,"primary")}</div></article>`;
}

function view(s) {
  const local = s.url.startsWith("http:");
  return `<div class="panel-title"><h2>Integrações com IA · MCP</h2>
    ${button("toggle", s.enabled ? "Desativar" : "Ativar MCP", "", s.enabled ? "" : "primary")}</div>
    <p>${s.enabled ? "Ativo para" : "Desativado para"} <strong>${esc(app.account.name)}</strong>. Cada conta controla seus próprios acessos.</p>
    ${s.request ? `<article class="mcp-review"><strong>${esc(s.request.name)} pediu acesso</strong>
      <p>${esc(s.request.callback)}</p><div class="buttons">${button("deny","Recusar")}
      ${s.enabled ? button("consent","Revisar acesso","","primary") : "Ative o MCP para revisar as permissões."}</div></article>` : ""}
    ${s.enabled ? `<div class="mcp-line"><code>${esc(s.url)}</code><div class="buttons">
      ${button("copy","Copiar URL")}${button("config","Baixar configuração")}${button("test","Testar")}</div></div>
      <p>${local ? "Somente neste computador. Para acesso pela rede, configure HTTPS no servidor." : "O cliente precisa alcançar este endereço HTTPS."}
        Conecte por OAuth ou gere um token individual.</p>
      <details><summary>Como conectar uma IA</summary>
        <ol><li>Adicione a URL no cliente MCP como Streamable HTTP.</li>
        <li>Entre pelo navegador e confira seu nome e as permissões. Se o cliente exigir token, crie um por perfil e guarde no campo de segredo.</li>
        <li>Peça à IA para chamar <code>minha_conta</code> e confira o ID abaixo antes de compartilhar dados.</li></ol>
        <p>ID desta conta <code>${esc(app.account.id)}</code></p>
        <p>A configuração JSON é um exemplo para clientes com mcpServers. Ela não inclui o token.</p></details>
      <div class="mcp-line"><h3>Pendentes (${s.waiting.length})</h3>${button("refresh","Atualizar")}</div>
      ${s.waiting.map(proposal).join("") || "<p>Nenhum pedido aguardando aprovação.</p>"}
      ${s.files.map(f => button("download",`Baixar ${esc(f.format.toUpperCase())} · ${esc(f.month)}`,f.id)).join("")}
      <div class="mcp-line"><h3>Conexões (${s.grants.length})</h3>${button("token","Criar token","","primary")}</div>
      ${s.grants.map(g => `<div class="mcp-line"><div><strong>${esc(g.name)} · ${g.type}</strong>
        <p>${g.confirmed ? "Consulta confirmada" : "Autorizado, aguardando consulta"} · Expira em ${date(g.until)}${g.last ? " · Último uso " + date(g.last) : ""}</p>
        <small>${g.rights.map(r => rights[r]).join(" · ")}${g.direct ? " · Lançamento direto" : ""}</small></div>
        <div class="buttons">${button("reduce","Permissões",g.id)}${button("revoke","Revogar",g.id,"danger")}</div></div>`).join("")}` : ""}
    ${s.history.length ? `<details><summary>Atividade recente</summary>${s.history.map(h =>
      `<p>${date(h.at)} · ${esc(h.client)} · ${h.ops.map((op,i) => label(op) + (h.targets?.[i] ? " (" + esc(h.targets[i]) + ")" : "")).join(", ")} · ${label(h.status)}</p>`).join("")}</details>` : ""}
    <p role="status"></p>`;
}

export function mount(panel) {
  let state, generation = 0;
  const ticket = location.hash.match(/^#mcp=([\w-]+)$/)?.[1];
  async function refresh() {
    const request = ++generation;
    try {
      const next = await api(null, ticket ? "?ticket=" + ticket : "");
      if (request !== generation || !panel.isConnected) return;
      if (JSON.stringify(state) === JSON.stringify(next)) return;
      const expanded = Array.from(panel.querySelectorAll("details[open]"), d => d.querySelector("summary").textContent);
      state = next;
      panel.innerHTML = view(state);
      for (const d of panel.querySelectorAll("details")) d.open = expanded.includes(d.querySelector("summary").textContent);
      if (ticket && request === 1) panel.scrollIntoView({ block: "start" });
    } catch (error) {
      panel.innerHTML = `<h2>Integrações com IA · MCP</h2><p>${esc(error.message)}</p>${button("retry","Tentar novamente")}`;
      state = null;
    }
  }
  panel.addEventListener("sync", refresh);
  panel.onclick = async e => {
    const target = e.target.closest("[data-mcp]");
    if (!target) return;
    const { mcp, id } = target.dataset;
    const feedback = panel.querySelector('[role="status"]');
    target.disabled = true;
    try {
      if (mcp === "retry") {
        if (ticket) history.replaceState(null, "", location.pathname);
        return mountAgain();
      }
      if (mcp === "refresh") return await refresh();
      if (mcp === "copy") {
        await navigator.clipboard.writeText(state.url);
        feedback.textContent = "URL copiada.";
        return;
      }
      if (mcp === "config") {
        const config = { mcpServers: { sf: { type: "http", url: state.url } } };
        return download(new Blob([JSON.stringify(config, null, 2)], { type: "application/json" }), "sf-mcp.json");
      }
      if (mcp === "test") {
        const meta = await fetch("/.well-known/oauth-protected-resource/mcp");
        const check = await fetch("/mcp", { method: "POST" });
        if (!meta.ok || (await meta.json()).resource !== state.url || check.status !== 401) throw new Error("Confira a configuração do servidor.");
        feedback.textContent = "Servidor acessível neste navegador. Autenticação exigida.";
        return;
      }
      if (mcp === "download") {
        const file = state.files.find(f => f.id === id);
        return download(await api(null, "/download?id=" + id), "sf-" + file.month + "." + file.format);
      }
      if (mcp === "consent" || mcp === "token" || mcp === "reduce") {
        return settings(mcp, mcp === "consent" ? state.request : state.grants.find(g => g.id === id), ticket, refresh);
      }
      if (mcp === "deny") return location.replace((await api({ action: "consent", ticket, allow: false })).redirect);
      if (mcp === "toggle") {
        if (state.enabled && !confirm("Desativar o MCP e revogar todas as conexões desta conta?")) return;
        await api({ action: "enable", enabled: !state.enabled });
      }
      if (mcp === "revoke" && confirm("Revogar esta conexão e invalidar os pedidos dela?")) await api({ action: "revoke", id });
      if (mcp === "approve" || mcp === "reject") {
        await api({ action: "decide", id, allow: mcp === "approve" });
        if (await refreshRemote()) return render();
      }
      await refresh();
    } catch (error) { if (feedback) feedback.textContent = error.message; }
    finally { target.disabled = false; }
  };
  function mountAgain() {
    panel.removeEventListener("sync", refresh);
    mount(panel);
  }
  void refresh();
}
