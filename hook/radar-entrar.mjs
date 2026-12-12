// Instala o simplaOS neste computador. Rodar uma vez, depois do git clone, de qualquer pasta: node <clone>/hook/radar-entrar.mjs
// 1. Mostra quem ainda não ativou; o dev escolhe o próprio nome.
// 2. Gera o token aqui, manda só o hash para a central (uma ativação por pessoa) e grava o token em ~/.simplaos/token.
// 3. Liga o porteiro uma vez no Claude Code do usuário: vale em todo projeto, só envia nos repos da lista da central,
//    e a cada 3 h faz git pull no clone (é assim que as versões novas chegam).
// Outros usos:  --mostrar         imprime o token (painel, nuvem, outro computador)
//               --token           cola um token já ativado (segundo computador)
//               --sem-resumo      desliga o resumo pelo Haiku da assinatura (apaga ~/.simplaos/turnos-on)
// Não mexe em nada fora de ~/.simplaos e dos hooks do simplaOS nos settings.json. Para desativar: apague ~/.simplaos/token.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const arqToken = join(homedir(), ".simplaos", "token");
const opcao = (o) => process.argv.includes(o);

// ---------- Visual (cores só em terminal; NO_COLOR desliga, FORCE_COLOR liga) ----------

const ESC = String.fromCharCode(27);
const usaCor = !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR);
const estilo = (cod) => (s) => (usaCor ? `${ESC}[${cod}m${s}${ESC}[0m` : String(s));
const negrito = estilo("1"), fraco = estilo("2"), laranja = estilo("38;5;208"), verde = estilo("32"), vermelho = estilo("31");
const ok = (s) => console.log(`${verde("✔")} ${s}`);
const falha = (s) => `${vermelho("✖")} ${s}`;
const secao = (s) => console.log(`\n${negrito(s)}`);
const banner = () => console.log(`\n${laranja("◆")} ${negrito("simplaOS")} ${fraco("· ativação")}`);
const uniforme = (p) => p.split(String.fromCharCode(92)).join("/");

const ler = (f) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };

// ---------- Perguntas (terminal ou stdin redirecionado; resposta oculta para o token) ----------

const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
let mudo = false, fechado = false;
const escrever = rl._writeToOutput?.bind(rl);
if (escrever) rl._writeToOutput = (s) => { if (!mudo) escrever(s); };
const fila = [], esperando = [];
rl.on("line", (l) => (esperando.length ? esperando.shift()(l) : fila.push(l)));
rl.on("close", () => { fechado = true; while (esperando.length) esperando.shift()(""); });

function perguntar(texto, oculto = false) {
  rl.setPrompt(texto); rl.prompt();
  mudo = oculto;
  return new Promise((resolve) => {
    const fim = (l) => { if (mudo) process.stdout.write("\n"); mudo = false; resolve(l.trim()); };
    if (fila.length) fim(fila.shift());
    else if (fechado) fim("");
    else esperando.push(fim);
  });
}
const sair = (msg, codigo = 0) => { console.log(msg); rl.close(); process.exit(codigo); };
const seta = laranja("›");

// ---------- Central ----------

let url = process.env.RADAR_URL;
try { url ||= JSON.parse(readFileSync(join(aqui, "radar.json"), "utf8")).url; } catch { /* tratado abaixo */ }
if (!url) sair(falha("Não achei a URL da central (radar.json ao lado deste script)."), 1);

const central = async (caminho, init = {}) => {
  try { return await fetch(url + caminho, { ...init, signal: AbortSignal.timeout(10000) }); }
  catch { return null; }
};
const tokenValido = async (t) => (await central("", { headers: { "x-radar-token": t } }))?.status === 200;

const gravarToken = (t) => {
  mkdirSync(dirname(arqToken), { recursive: true });
  writeFileSync(arqToken, t + "\n", { mode: 0o600 });
};

// ---------- Fluxos ----------

if (opcao("--mostrar")) {
  const t = ler(arqToken);
  sair(t ? `${fraco("Seu token do simplaOS (não compartilhe):")}\n${t}` : falha("Este computador ainda não está ativado."), t ? 0 : 1);
}

banner();

if (opcao("--token")) {
  const t = await perguntar(`\nCole o token do outro computador ${seta} `, true);
  if (!t) sair(falha("Nenhum token. Nada mudou."), 1);
  if (!(await tokenValido(t))) sair(falha("Token não reconhecido (ou central fora do ar). Nada mudou."), 1);
  gravarToken(t);
  ok("Token conferido e salvo.");
} else if (ler(arqToken) && (await tokenValido(ler(arqToken)))) {
  ok("Este computador já está ativado.");
} else {
  const r = await central("?acao=membros");
  if (!r?.ok) sair(falha("Sem conexão com a central. Tente de novo em alguns minutos."), 1);
  const pendentes = (await r.json()).membros.filter((m) => !m.ativo);
  const ajuda = fraco("Ativou em outro computador? Rode com --token. Não está na lista? Peça para cadastrarem você.");
  if (!pendentes.length) sair(`${falha("Todos já ativaram.")}\n${ajuda}`, 1);

  secao("Quem é você?");
  pendentes.forEach((m, i) => console.log(`  ${laranja(`${i + 1}.`)} ${m.nome}`));
  const n = Number(await perguntar(`${seta} Número: `));
  const eu = pendentes[n - 1];
  if (!eu) sair(`${falha("Número inválido. Nada mudou.")}\n${ajuda}`, 1);
  if (/^n/i.test(await perguntar(`Ativar como ${negrito(eu.nome)}? ${fraco("(S/n)")} `))) sair("Cancelado. Nada mudou.");

  const token = randomBytes(24).toString("hex");
  const token_hash = createHash("sha256").update(token).digest("hex");
  const reg = await central("?acao=registrar", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ membro_id: eu.id, token_hash }),
  });
  if (reg?.status === 409) sair(falha(`${eu.nome} já foi ativado. Não foi você? Avise o responsável.`), 1);
  if (!reg?.ok) sair(falha("A central não confirmou. Nada foi salvo; tente de novo."), 1);
  gravarToken(token);
  ok(`Ativado como ${negrito(eu.nome)}  ${fraco("token em ~/.simplaos/token")}`);
}

// ---------- Instalação única no Claude Code deste usuário ----------

const pastaSimplaos = join(homedir(), ".simplaos");
const { garantir, ligar } = await import("./instalacao.mjs");
console.log("");
if (!garantir()) sair(falha(`${join(homedir(), ".claude", "settings.json")} não é um JSON válido. Não alterei; corrija e rode de novo.`), 1);
ok(`Ligado no seu Claude Code ${fraco(`(qualquer pasta e branch; atualiza sozinho a partir de ${uniforme(dirname(aqui))})`)}`);
if (!ler(join(pastaSimplaos, "git"))) console.log(falha("Não achei o git: as versões novas não vão chegar sozinhas."));

const rc = await central("?acao=config", { headers: { "x-radar-token": ler(arqToken) } });
const repos = rc?.ok ? (await rc.json()).repos : null;
if (Array.isArray(repos)) writeFileSync(join(pastaSimplaos, "repos.json"), JSON.stringify(repos));
console.log(fraco(`  Monitorados: ${Array.isArray(repos) ? repos.join(", ") || "nenhum" : "a lista vem da central no próximo uso"}`));
if (process.env.RADAR_TOKEN && process.env.RADAR_TOKEN.trim() !== ler(arqToken)) {
  console.log(falha("A variável de ambiente RADAR_TOKEN vence o token salvo e é outra: apague essa variável do Windows e reabra o VS Code."));
}

// Instalações antigas (hook copiado nos repos e nas pastas): tira o simplaOS das pastas ligadas uma a uma e apaga as cópias velhas.
let antigas = [];
try { antigas = JSON.parse(ler(join(pastaSimplaos, "pastas.json"))); } catch { /* nunca ligou pasta */ }
for (const d of antigas) if (existsSync(join(d, ".claude", "settings.json"))) ligar(join(d, ".claude", "settings.json"), null);
for (const f of ["atual", "atual-repo", "atual-verificado", "radar-hook.mjs", "pastas.json"]) rmSync(join(pastaSimplaos, f), { recursive: true, force: true });

// Resumo do trabalho pelo Haiku da assinatura do próprio dev (radar-turno.mjs, no fim de cada resposta): precisa do comando claude.
const chaveTurnos = join(pastaSimplaos, "turnos-on");
if (opcao("--sem-resumo")) {
  if (existsSync(chaveTurnos)) unlinkSync(chaveTurnos);
  mkdirSync(pastaSimplaos, { recursive: true });
  writeFileSync(join(pastaSimplaos, "turnos-off"), ""); // o hook não religa sozinho
  console.log(`${fraco("○")} Resumo pelo Haiku desligado ${fraco("(a central resume pelo pedido)")}`);
} else {
  for (const f of ["turnos-off", "turnos-tentou"]) if (existsSync(join(pastaSimplaos, f))) unlinkSync(join(pastaSimplaos, f));
  // mesmo jeito que o radar-turno.mjs chama (sem shell): um claude.cmd do npm no Windows não serve e a chave fica desligada
  const versao = spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 30000, windowsHide: true }).stdout ?? "";
  if (/\d/.test(versao)) {
    mkdirSync(pastaSimplaos, { recursive: true });
    writeFileSync(chaveTurnos, "");
    ok(`Resumo do trabalho ligado ${fraco("(Haiku da sua assinatura, no fim de cada resposta)")}`);
  } else console.log(falha("Não achei o comando claude no terminal: o resumo fica pela central."));
}

console.log("");
ok("Pronto! Reinicie as sessões abertas do Claude Code.");
sair(fraco(`  Token para o painel ou a nuvem: node "${uniforme(join(aqui, "radar-entrar.mjs"))}" --mostrar\n`));
