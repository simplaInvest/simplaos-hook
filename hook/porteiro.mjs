// Porteiro do simplaOS: o instalador o copia para ~/.simplaos e o liga no Claude Code do usuário (~/.claude/settings.json).
// Roda em todo evento de toda sessão, em qualquer pasta. Executa o hook da pasta onde o simplaOS foi clonado (~/.simplaos/codigo)
// e, no máximo a cada 3 h, faz git pull nela em segundo plano: é assim que as versões novas chegam.
// Se o hook do clone quebrar ou sumir, a reserva (última cópia que rodou) segue enviando, e o próximo pull traz o conserto.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const pasta = join(homedir(), ".simplaos"), marca = join(pasta, "pull-em");
let codigo = "";
try { codigo = readFileSync(join(pasta, "codigo"), "utf8").trim(); } catch { /* sem instalação */ }
let antes = 0;
try { antes = statSync(marca).mtimeMs; } catch { /* nunca buscou */ }
if (codigo && Date.now() - antes > 3 * 36e5) {
  try {
    writeFileSync(marca, "");
    // --ff-only: quem desenvolve o simplaOS no próprio clone nunca perde nada (o pull só não avança).
    let git = "git";
    try { git = readFileSync(join(pasta, "git"), "utf8").trim() || "git"; } catch { /* usa o do PATH */ }
    spawn(git, ["-C", codigo, "pull", "--ff-only", "-q"], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }, // sem janela de login no meio da sessão
    }).on("error", () => {}).unref();
  } catch { /* tenta no próximo evento */ }
}
globalThis.SIMPLAOS_PORTEIRO = true;
try { if (!codigo) throw 0; await import(pathToFileURL(join(codigo, "hook", "radar-hook.mjs")).href); }
catch { try { await import(pathToFileURL(join(pasta, "radar-hook-reserva.mjs")).href); } catch { /* nunca falha a sessão */ } }
