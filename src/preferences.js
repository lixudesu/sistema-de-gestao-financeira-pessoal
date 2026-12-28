import { app, lists, nameKey } from "./context.js";
import { action } from "./components.js";
import { input, open } from "./forms.js";
import { saveState } from "./logic.js";
import { render } from "./ui.js";

export function addChoice(key) {
  const meta = lists[key];
  const values = app.state.settings[key];
  const existing = new Set(values.map(nameKey));
  const suggestions = [...meta.defaults, ...meta.suggestions].filter(value => !existing.has(nameKey(value)));
  const choices = suggestions.map((value, index) => action("suggest", value, null, index, "suggestion"));
  const body = input(meta.label, "name", "", 'required maxlength="90" autocomplete="off" placeholder="Digite um nome"') +
    (choices.length ? `<div class="suggestions"><small>Sugestões</small>
      <div class="tags">${choices.slice(0, 4).join("")}</div>
      ${choices.length > 4 ? `<details><summary>Ver mais sugestões</summary>
        <div class="tags">${choices.slice(4).join("")}</div></details>` : ""}</div>` : "");
  const form = open(meta.add, body, data => {
    if (!data.name) return "Informe um nome.";
    if (existing.has(nameKey(data.name))) return "Essa opção já existe.";
    values.unshift(data.name);
    saveState();
  }, "Adicionar");
  const name = form.elements.namedItem("name");
  form.onclick = event => {
    const button = event.target.closest('[data-action="suggest"]');
    if (button) {
      name.value = suggestions[button.dataset.key];
      name.focus();
    }
  };
  name.focus();
}

export function removeChoice(key) {
  const [list, index] = key.split(":");
  const values = app.state.settings[list];
  if (!window.confirm(`Remover “${values[index]}” das opções? Os lançamentos anteriores serão preservados.`)) return;
  values.splice(Number(index), 1);
  saveState();
  render();
}

const errors = {
  name_in_use: "Esse nome já está em uso.",
  invalid_credentials: "Confira o nome e o tamanho das senhas.",
  incorrect_credentials: "Senha atual incorreta.",
  sign_in_required: "Sua sessão expirou. Entre novamente.",
  too_many_attempts: "Aguarde um minuto para tentar novamente.",
};

export function editProfile(field) {
  const rename = field === "name";
  const current = 'type="password" minlength="8" maxlength="128" required autocomplete="current-password"';
  const next = 'type="password" minlength="8" maxlength="128" required autocomplete="new-password"';
  const username = input("Nome de login", "name", app.account.name,
    'required maxlength="40" autocomplete="username"' + (rename ? "" : " readonly"));
  const body = username + input("Senha atual", "password", "", current) +
    (rename ? "" : input("Nova senha", "newPassword", "", next) + input("Confirme a nova senha", "confirm", "", next)) +
    "<small>Os outros aparelhos precisarão entrar novamente.</small>";
  const form = open(rename ? "Alterar nome" : "Alterar senha", body, () => {});
  const dialog = form.closest("dialog");
  const error = form.querySelector('[role="alert"]');
  const preventCancel = event => event.preventDefault();
  dialog.addEventListener("close", () => form.reset(), { once: true });
  form.onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(form);
    const name = data.get("name").trim();
    const password = data.get("password");
    const newPassword = rename ? undefined : data.get("newPassword");
    if (rename && (!name || name === app.account.name)) {
      error.textContent = "Informe um novo nome de login.";
      return;
    }
    if (!rename && newPassword !== data.get("confirm")) {
      error.textContent = "As senhas novas são diferentes.";
      return;
    }
    error.textContent = "";
    form.inert = true;
    dialog.addEventListener("cancel", preventCancel);
    try {
      const response = await fetch("/api/session", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-SF-Account": app.account.id },
        body: JSON.stringify({ name, password, newPassword }),
      });
      const result = await response.json();
      if (!response.ok) {
        error.textContent = errors[result.error] || "Não foi possível atualizar a conta.";
        return;
      }
      app.account.name = result.account.name;
      document.getElementById("account-name").textContent = app.account.name;
      dialog.close();
      render();
      document.getElementById("profile-feedback").textContent = rename ? "Nome de login atualizado." : "Senha atualizada.";
    } catch {
      error.textContent = "Falha na conexão. Confira os dados da conta e tente novamente.";
    } finally {
      form.inert = false;
      dialog.removeEventListener("cancel", preventCancel);
    }
  };
}
