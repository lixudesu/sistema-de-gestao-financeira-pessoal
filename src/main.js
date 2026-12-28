import "@fontsource-variable/manrope/index.css";
import { app } from "./context.js";
import { clearPendingChanges, hasPendingChanges, hydrateState, refreshRemote } from "./logic.js";
import { render } from "./ui.js";
import { bindEvents } from "./events.js";

const sessionEndpoint = "/api/session";
const errors = {
  invalid_credentials: "Use um nome de até 40 caracteres e uma senha de 8 a 128 caracteres.",
  incorrect_credentials: "Nome ou senha incorretos.",
  name_in_use: "Esse nome já está em uso. Escolha outro ou entre na sua conta.",
  too_many_attempts: "Muitas tentativas. Aguarde um minuto e tente novamente.",
};

function showSignIn(message = "") {
  const gate = document.getElementById("account-gate");
  const form = document.getElementById("account-form");
  const feedback = document.getElementById("account-message");
  feedback.textContent = message;
  gate.hidden = false;

  form.onsubmit = async (event) => {
    event.preventDefault();
    const { name, password } = Object.fromEntries(new FormData(form));
    const mode = event.submitter?.value ?? "login";
    const buttons = form.querySelectorAll("button");
    buttons.forEach((button) => { button.disabled = true; });
    feedback.textContent = "";

    try {
      const response = await fetch(sessionEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, password, mode }),
      });
      const result = await response.json();
      if (!response.ok) {
        feedback.textContent = errors[result.error] ?? "Não foi possível entrar. Tente novamente.";
        return;
      }
      form.reset();
      window.location.reload();
    } catch {
      feedback.textContent = "Servidor indisponível. Tente novamente em instantes.";
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  };
}

function bindAccount(account, shell) {
  document.getElementById("account-name").textContent = account.name;
  document.getElementById("account-controls").hidden = false;
  document.getElementById("account-sign-out").onclick = async () => {
    shell.inert = true;
    try {
      if (await hasPendingChanges()) {
        const discard = window.confirm("Há alterações que não chegaram ao servidor. Sair e descartá-las? Cancele para exportá-las em Configuração.");
        if (!discard) return;
      }

      const response = await fetch(sessionEndpoint, {
        method: "DELETE",
        headers: { "X-SF-Account": account.id },
      });
      if (!response.ok && response.status !== 401) throw new Error("sign_out_failed");
      clearPendingChanges();
      window.location.reload();
    } catch {
      window.alert("Não foi possível sair. Verifique a conexão e tente novamente.");
    } finally {
      shell.inert = false;
    }
  };
}

async function init() {
  const shell = document.getElementById("app-shell");
  let account = null;
  try {
    const response = await fetch(sessionEndpoint, { headers: { Accept: "application/json" } });
    if (response.status !== 404) {
      if (!response.ok) throw new Error("session_unavailable");
      ({ account } = await response.json());
      if (!account) {
        showSignIn();
        return;
      }
    }
    app.state = await hydrateState(account?.id);
  } catch (error) {
    showSignIn(error?.message === "remote_401"
      ? "Entre novamente para abrir sua planilha."
      : "Não foi possível carregar a planilha. Tente novamente em instantes.");
    return;
  }

  bindEvents();
  app.account = account;
  if (account) bindAccount(account, shell);
  if (account) {
    if (location.hash.startsWith("#mcp=")) app.activeView = "settings";
    let refreshing = false;
    const sync = async () => {
      if (refreshing || document.hidden || document.querySelector("dialog[open]")) return;
      refreshing = true;
      try {
        if (await refreshRemote()) render();
        else if (app.activeView === "settings") document.getElementById("mcp-panel")?.dispatchEvent(new Event("sync"));
      } catch {
        // Retry when the tab becomes active or on the next poll.
      } finally { refreshing = false; }
    };
    window.addEventListener("focus", sync);
    window.setInterval(sync, 25000);
  }
  shell.hidden = false;
  render();
}

void init();
