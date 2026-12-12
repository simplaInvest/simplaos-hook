// Liga o simplaOS nesta máquina. Usado pelo instalador e pelo próprio hook a cada fim de resposta: assim uma mudança no porteiro,
// na reserva ou nos eventos ligados chega a todos junto com o git pull, sem ninguém rodar nada.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PASTA = join(homedir(), ".simplaos");
const HOOK = dirname(fileURLToPath(import.meta.url)); // <clone>/hook
const ler = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const barra = (p) => p.split(String.fromCharCode(92)).join("/");

// Eventos que o Claude Code entrega ao porteiro (o matcher do PostToolUse filtra as ferramentas).
const EVENTOS = [["UserPromptSubmit"], ["PostToolUse", "Edit|Write|Bash"], ["Stop"], ["SessionEnd"]];

// Põe (ou, com comando null, tira) o simplaOS num settings.json, sem mexer no resto. Só grava se mudar.
// Devolve false se o arquivo existir e não for JSON (aí não mexe).
export function ligar(arq, comando) {
  const antes = ler(arq);
  let cfg = {};
  if (antes.trim()) { try { cfg = JSON.parse(antes); } catch { return false; } }
  const ehRadar = (h) => /radar-hook\.mjs|porteiro\.mjs/.test(JSON.stringify(h));
  cfg.hooks ??= {};
  for (const [evento, matcher] of EVENTOS) {
    const grupos = (cfg.hooks[evento] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !ehRadar(h)) }))
      .filter((g) => g.hooks.length);
    if (comando) {
      const entrada = { type: "command", command: "node", args: [comando], timeout: 10 };
      grupos.push(matcher ? { matcher, hooks: [entrada] } : { hooks: [entrada] });
    }
    if (grupos.length) cfg.hooks[evento] = grupos; else delete cfg.hooks[evento];
  }
  if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
  // compara o conteúdo, não o texto: o arquivo do usuário só é regravado se a ligação mudar
  let igual = false;
  try { igual = JSON.stringify(JSON.parse(antes)) === JSON.stringify(cfg); } catch { /* arquivo novo */ }
  if (!igual) { mkdirSync(dirname(arq), { recursive: true }); writeFileSync(arq, JSON.stringify(cfg, null, 2) + "\n"); }
  return true;
}

// Grava onde está o clone, copia porteiro e reserva para ~/.simplaos e liga o porteiro no Claude Code do usuário.
export function garantir() {
  mkdirSync(PASTA, { recursive: true });
  const raiz = barra(dirname(HOOK));
  if (ler(join(PASTA, "codigo")) !== raiz) writeFileSync(join(PASTA, "codigo"), raiz);
  // A reserva (cópia do hook fora do clone) segue enviando se o clone quebrar ou sumir.
  for (const [de, para] of [["porteiro.mjs", "porteiro.mjs"], ["radar-hook.mjs", "radar-hook-reserva.mjs"], ["radar-turno.mjs", "radar-turno.mjs"], ["radar.json", "radar.json"]]) {
    const c = ler(join(HOOK, de));
    if (c && c !== ler(join(PASTA, para))) writeFileSync(join(PASTA, para), c);
  }
  // Caminho do git: o Claude Code (extensão do VS Code, app) pode rodar sem o git no PATH, e sem ele o git pull nunca atualizaria.
  // Grava quando acha (no instalador, rodado no terminal onde o clone funcionou); nunca apaga um caminho que já funcionou.
  const w = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8", timeout: 5000, windowsHide: true }).stdout ?? "";
  const git = w.split(/\r?\n/).map((l) => l.trim()).find((l) => /git(\.exe)?$/i.test(l));
  if (git && git !== ler(join(PASTA, "git"))) writeFileSync(join(PASTA, "git"), git);
  return ligar(join(homedir(), ".claude", "settings.json"), barra(join(PASTA, "porteiro.mjs")));
}

export const instalado = () => existsSync(join(PASTA, "porteiro.mjs"));
