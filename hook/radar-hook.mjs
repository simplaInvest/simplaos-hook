// Hook do simplaOS. Lê o evento do Claude Code no stdin e envia à central.
// Roda pelo porteiro (~/.simplaos/porteiro.mjs, ligado no Claude Code do usuário) a partir da pasta onde o simplaOS foi clonado.
// Nunca bloqueia nem falha a sessão: qualquer erro termina em exit 0.
import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync, readdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

// Suba a versão a cada mudança do hook (AAAA-MM-DD.n): o painel mostra quem está com qual.
const VERSAO = "2026-12-11.3";

const ler = (f) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };
const pasta = join(homedir(), ".simplaos");
const versaoDe = (texto) => texto.match(/^const VERSAO = "([^"]+)"/m)?.[1] ?? "";
const maisNova = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;

// URL da central: radar.json ao lado deste script. Token pessoal: ~/.simplaos/token (gravado pelo radar-entrar.mjs).
// Variáveis de ambiente têm prioridade (sessões na nuvem usam RADAR_TOKEN).
let CFG = {};
try { CFG = JSON.parse(ler(new URL("./radar.json", import.meta.url))); } catch { /* sem config */ }
const URL_ = process.env.RADAR_URL || CFG.url;
const TOKEN = process.env.RADAR_TOKEN || ler(join(homedir(), ".simplaos", "token"));

// Repos monitorados (dono/repo do GitHub, em minúsculas): lista da central (dev_config "repos"), guardada em ~/.simplaos/repos.json.
const ARQ_REPOS = join(pasta, "repos.json");
async function buscarRepos() {
  if (!URL_ || !TOKEN) return null;
  const r = await fetch(URL_ + "?acao=config", { headers: { "x-radar-token": TOKEN }, signal: AbortSignal.timeout(2500) });
  const { repos } = await r.json();
  if (!Array.isArray(repos)) return null;
  mkdirSync(pasta, { recursive: true }); writeFileSync(ARQ_REPOS, JSON.stringify(repos));
  return repos;
}
// refrescar: no fim de resposta, se a lista guardada tem mais de 1 h (mudança na central chega em até 1 h a quem está usando).
async function reposMonitorados(refrescar) {
  let l = null, velha = true;
  try { l = JSON.parse(ler(ARQ_REPOS)); velha = Date.now() - statSync(ARQ_REPOS).mtimeMs > 36e5; } catch { /* sem lista guardada */ }
  if (!l || (refrescar && velha)) { try { l = (await buscarRepos()) ?? l; } catch { /* central fora: fica com a guardada */ } }
  return Array.isArray(l) ? l.map((x) => String(x).toLowerCase()) : null;
}

// Chamado por outro caminho que não o porteiro (settings.json antigo de um repo) com o porteiro instalado: sai, senão cada evento chegaria duas vezes.
const PORTEIRO = !!globalThis.SIMPLAOS_PORTEIRO;
const NUVEM = !!globalThis.SIMPLAOS_NUVEM; // sessão na nuvem (claude.ai/code), rodada pelo .claude/simplaos-nuvem.mjs dos repos
if (!PORTEIRO && ler(join(homedir(), ".claude", "settings.json")).includes("porteiro.mjs")) process.exit(0);
if (!URL_ || !TOKEN) process.exit(0);

// Acha o repo subindo as pastas até um .git, sem chamar o git: no Windows o node nem sempre acha o git no PATH,
// e aí toda edição saía sem arquivo, sem repo e sem branch. Worktree (.git é arquivo "gitdir: …") conta como o repo principal.
function repoDe(p) {
  let d = norm(p).replace(/^\/([a-z])\//i, process.platform === "win32" ? "$1:/" : "/$1/"); // /c/x do Git Bash -> c:/x
  for (let i = 0; i < 64; i++) {
    let gitdir = "";
    try {
      const g = join(d, ".git");
      if (statSync(g).isDirectory()) gitdir = g;
      else { const m = ler(g).match(/^gitdir:\s*(.+)$/m); if (m) gitdir = resolve(d, m[1].trim()); }
    } catch { /* sem .git aqui */ }
    // Um .git perdido na pasta do usuário (C:\Users\x) não é projeto: sem isso, scratchpad e arquivos soltos viravam o "repo" x.
    if (gitdir && norm(d).toLowerCase() === norm(homedir()).toLowerCase()) return null;
    if (gitdir) {
      const gd = norm(gitdir);
      const comum = gd.includes("/.git/worktrees/") ? gd.split("/.git/worktrees/")[0] : gd.endsWith("/.git") ? gd.slice(0, -5) : d;
      const head = ler(join(gitdir, "HEAD")).match(/^ref: refs\/heads\/(.+)$/);
      // O repo é reconhecido pelo endereço no GitHub (remote origin; sem ele, o primeiro remote), não pelo nome da pasta.
      const cfg = ler(join(comum, ".git", "config"));
      const origem = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1] ?? cfg.match(/\[remote "[^"]*"\][^[]*?url\s*=\s*(\S+)/)?.[1] ?? "";
      const gh = origem.replace(/\.git$/, "").match(/[:/]([^/:]+\/[^/:]+)$/)?.[1] ?? ""; // https://github.com/dono/repo(.git) ou git@github.com:dono/repo
      return { raiz: norm(d).replace(/\/+$/, ""), nome: gh.split("/")[1] || norm(comum).split("/").filter(Boolean).pop(), branch: head ? head[1] : "", gh: gh.toLowerCase() };
    }
    const cima = dirname(d);
    if (cima === d) break;
    d = cima;
  }
  return null;
}

// Remove o que parece segredo antes de sair da máquina. Antes do corte, tira os blocos que o Claude Code ou extensões injetam
// no pedido (o do Claude in Chrome ocupava os 300 caracteres e o pedido real se perdia).
const limpar = (t = "") => t
  .replace(/<(browser_instruction|system-reminder|ide_opened_file|ide_selection)\b[^>]*>[\s\S]*?<\/\1>/gi, "").trim()
  .replace(/\b(sk|pk|ghp|eyJ)[\w-]{16,}/g, "[segredo]")
  .replace(/\b(senha|password|token|secret|apikey|api_key)\s*[:=]\s*\S+/gi, "$1=[segredo]")
  .replace(/\b[a-f0-9]{32,}\b/gi, "[segredo]")
  .slice(0, 300);

const norm = (p) => p.replace(/\\/g, "/");

// Etapa de entrega vista num comando do terminal: "commit" | "push" | "deploy" | null.
// Deploy não tem comando padrão: vale a lista "deploy" do radar.json (expressões regulares); sem ela, as de baixo.
// shortcut: olha o comando escrito, não o efeito, e um `cd` antes do git conta pelo cwd da sessão; trocar por leitura do git/CI se errar muito.
const DEPLOY = (CFG.deploy ?? ["wrangler(@\\S+)? (pages )?deploy", "vercel (deploy )?--prod", "netlify deploy --prod", "supabase functions deploy", "firebase deploy", "hostinger up"]).map((d) => new RegExp(d));
const ORDEM = ["commit", "push", "deploy"];
function etapaDoComando(cmd = "", resp = {}) {
  if (resp.interrupted || (resp.exitCode ?? resp.exit_code ?? 0) !== 0) return null;
  let melhor = -1;
  for (const parte of String(cmd).split(/&&|\|\||;|\||\n/)) {
    const c = parte.trim();
    if (/--dry-run\b/.test(c)) continue;
    const g = c.match(/^git\s+(?:-C\s+\S+\s+)?(commit|push)\b/);
    const e = g ? g[1] : /^git\s/.test(c) ? null : DEPLOY.some((d) => d.test(c)) ? "deploy" : null;
    if (e) melhor = Math.max(melhor, ORDEM.indexOf(e));
  }
  return melhor < 0 ? null : ORDEM[melhor];
}

let raw = "";
for await (const c of process.stdin) raw += c;
try {
  const h = JSON.parse(raw);
  const cwd = h.cwd || process.cwd();
  // Sessão aberta na pasta mãe (sem git): o repo vem do arquivo editado.
  const bash = h.hook_event_name === "PostToolUse" && h.tool_name === "Bash";
  const etapa = bash ? etapaDoComando(h.tool_input?.command, h.tool_response) : null;
  if (bash && !etapa) process.exit(0); // o matcher pega todo Bash; só comando de entrega segue
  const arquivo = h.tool_input?.file_path;
  let repo = (arquivo && repoDe(dirname(arquivo))) || repoDe(cwd) || {};
  const raiz = repo.raiz || "";
  // Caminho relativo à raiz do repo, sem diferenciar maiúsculas (no Windows o drive vem "C:" de um lado e "c:" do outro).
  // Arquivo fora do repo (scratchpad, /tmp) não entra: não pertence a nenhuma área e só poluiria a central.
  const alvo = arquivo ? norm(arquivo).replace(/^\/([a-z])\//i, process.platform === "win32" ? "$1:/" : "/$1/") : "";
  const relativo = alvo && raiz && alvo.toLowerCase().startsWith(raiz.toLowerCase() + "/") ? alvo.slice(raiz.length + 1) : "";
  const mapa = { UserPromptSubmit: "prompt", PostToolUse: "edit", Stop: "stop", SessionEnd: "end" };
  const evento = etapa ? "etapa" : mapa[h.hook_event_name];
  if (!evento) process.exit(0);

  // Só os repos da lista da central (pelo endereço no GitHub: vale qualquer pasta, branch ou worktree do repo).
  // Pasta sem git conta se tiver um repo monitorado dentro (a pasta mãe do CRM). Sem lista (central fora e sem cache), não envia.
  const lista = await reposMonitorados(evento === "stop");
  const monitorado = (r) => !!r?.gh && !!lista?.includes(r.gh);
  const mae = () => { try { return readdirSync(cwd).some((n) => existsSync(join(cwd, n, ".git")) && monitorado(repoDe(join(cwd, n)))); } catch { return false; } };
  const vale = repo.raiz ? monitorado(repo) : mae();
  // Sessão que já tocou num repo monitorado segue monitorada até o fim, mesmo fora dele (planos, rascunhos, artefatos em pasta temporária):
  // esses eventos vão com o repo da sessão e sem o caminho do arquivo. O registro do turno guarda tudo o que cada resposta leu e editou.
  // shortcut: as marcas (uns bytes cada) nunca são apagadas; limpar as antigas se a pasta crescer demais.
  const marcaSessao = join(pasta, "sessoes-radar", String(h.session_id ?? "").replace(/[^\w-]/g, "") || "sem-id");
  if (vale) { try { mkdirSync(dirname(marcaSessao), { recursive: true }); writeFileSync(marcaSessao, JSON.stringify({ nome: repo.nome, branch: repo.branch })); } catch { /* segue */ } }
  else if (existsSync(marcaSessao)) { try { repo = JSON.parse(ler(marcaSessao)); } catch { repo = {}; } }
  else process.exit(0);

  // A cada fim de resposta: porteiro, reserva e ligação no Claude Code iguais aos do clone (o que muda chega a todos pelo git pull).
  // A reserva (~/.simplaos, sem o instalacao.mjs ao lado) não faz nada aqui.
  if (evento === "stop" && PORTEIRO && !process.env.RADAR_INTERNO) { try { (await import("./instalacao.mjs")).garantir(); } catch { /* segue */ } }

  // Registro do turno + resumo pelo Haiku do próprio dev, em processo separado (o dev não espera). Só liga com a chave ~/.simplaos/turnos-on.
  // Liga sozinho no 1º fim de resposta se o claude responder no PATH (sem pedir ao dev que rode o instalador). Recusa: turnos-off (--sem-resumo).
  // Uma tentativa por versão do hook: turnos-tentou guarda a VERSAO em que falhou. Fora do PATH, vale o executável desta sessão (CLAUDE_CODE_EXECPATH).
  if (evento === "stop" && !process.env.RADAR_INTERNO && !["turnos-on", "turnos-off"].some((f) => existsSync(join(pasta, f))) && ler(join(pasta, "turnos-tentou")) !== VERSAO) {
    const roda = (cmd) => spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 5000, windowsHide: true }).stdout ?? "";
    const v = roda("claude") || (process.env.CLAUDE_CODE_EXECPATH ? roda(process.env.CLAUDE_CODE_EXECPATH) : "");
    try { mkdirSync(pasta, { recursive: true }); if (/\d/.test(v)) writeFileSync(join(pasta, "turnos-on"), ""); else writeFileSync(join(pasta, "turnos-tentou"), VERSAO); } catch { /* sem escrita: segue sem o resumo */ }
  }
  const turnos = !process.env.RADAR_INTERNO && existsSync(join(pasta, "turnos-on")) && existsSync(fileURLToPath(new URL("./radar-turno.mjs", import.meta.url)));
  if (evento === "stop" && turnos && h.transcript_path) {
    spawn(process.execPath, [fileURLToPath(new URL("./radar-turno.mjs", import.meta.url)), h.transcript_path, h.session_id], {
      detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, RADAR_REPO: repo.nome || "crm (pasta mãe)", RADAR_BRANCH: repo.branch || "" },
    }).unref();
  }

  // O porteiro marca cada tentativa de git pull (pull-em); o git marca cada fetch que deu certo (FETCH_HEAD). Tentativa de mais de 10 min
  // sem fetch depois = o pull está falhando: a central então avisa na conversa (e só então, para não dar alarme falso a quem ficou dias sem usar).
  let pullFalhou = false;
  if (PORTEIRO) {
    try {
      const tentou = statSync(join(pasta, "pull-em")).mtimeMs;
      let buscou = 0; try { buscou = statSync(join(ler(join(pasta, "codigo")), ".git", "FETCH_HEAD")).mtimeMs; } catch { /* nunca buscou */ }
      pullFalhou = Date.now() - tentou > 6e5 && buscou < tentou;
    } catch { /* nunca tentou */ }
  }

  // Arquivos que a branch mudou em relação à main, inclusive editados fora do Claude: é o que vira conflito no merge.
  let branchArquivos;
  if (evento === "stop" && vale && repo.raiz) {
    const git = (...a) => spawnSync(ler(join(pasta, "git")) || "git", ["-C", repo.raiz, ...a], { encoding: "utf8", timeout: 5000, windowsHide: true }).stdout?.trim() ?? "";
    const base = git("merge-base", "HEAD", "origin/HEAD") || git("merge-base", "HEAD", "origin/main");
    if (base) branchArquivos = git("diff", "--name-only", base).split("\n").filter(Boolean).slice(0, 300);
  }

  const corpo = {
    session_id: h.session_id,
    evento,
    repo: repo.nome || "crm (pasta mãe)",
    branch: repo.branch || "",
    etapa,
    prompt: evento === "prompt" ? limpar(h.prompt) : undefined,
    arquivos: evento === "edit" && relativo && vale ? [relativo] : undefined,
    versao: VERSAO,
    bloqueio: true, // este hook sabe segurar o pedido quando a central manda (versão mínima)
    branch_arquivos: branchArquivos,
    global: PORTEIRO || NUVEM || undefined, // a central ignora, desta pessoa, o que vier dos hooks antigos das branches
    pull_falhou: pullFalhou || undefined,
    turnos: turnos || undefined, // a central deixa a abertura da missão para o 1º turno de trabalho
  };

  const r = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json", "x-radar-token": TOKEN },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(evento === "prompt" ? 4000 : 3000), // ~1 s normal; ~2 s quando a função acorda
  });

  // Aviso de conflito volta para a conversa como contexto adicional.
  if (evento === "prompt" || evento === "edit") {
    const { aviso, bloquear } = await r.json();
    // Abaixo da versão mínima (configurada na central): faz o git pull na hora e só segura o pedido se não der.
    // Sem resposta da central nunca chega aqui: na dúvida, libera.
    if (evento === "prompt" && bloquear?.minima) {
      const codigo = ler(join(pasta, "codigo"));
      if (codigo) spawnSync(ler(join(pasta, "git")) || "git", ["-C", codigo, "pull", "--ff-only", "-q"], { timeout: 20000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });
      if (!codigo || maisNova(bloquear.minima, versaoDe(ler(join(codigo, "hook", "radar-hook.mjs"))))) process.stdout.write(JSON.stringify({ decision: "block", reason: bloquear.texto }));
    } else if (aviso) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: h.hook_event_name, additionalContext: aviso },
      }));
    }
  }
} catch { /* silencioso de propósito */ }
process.exitCode = 0; // sem process.exit(): em pipes do Windows ele pode cortar a saída ainda não escrita
