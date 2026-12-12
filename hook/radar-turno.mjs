// simplaOS: registro do turno + resumo pelo Haiku da assinatura do dev. Disparado pelo radar-hook.mjs no Stop (com ~/.simplaos/turnos-on).
// Uso: node radar-turno.mjs <transcript.jsonl> <session_id> [--seco] [--do-inicio]
//   --seco: não grava o marcador nem envia nada; só imprime o registro.  --do-inicio: ignora o marcador.
// Lê a conversa só a partir do marcador (~/.simplaos/sessoes/<sid>.json: byte já lido + resumo atual),
// monta o turno sem IA (pedidos, texto do Claude, ações, tokens) e pede ao Haiku o resumo que anda.
// Resultado das ferramentas nunca sai daqui: tem conteúdo de arquivo, log e às vezes dado de cliente.
import { openSync, readSync, fstatSync, closeSync, readFileSync, writeFileSync, mkdirSync, statSync, unlinkSync, existsSync, readdirSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const [transcript, sid] = process.argv.slice(2);
// Mesma configuração do radar-hook.mjs: URL em radar.json ao lado, token em ~/.simplaos/token; variáveis de ambiente vencem.
const lerArq = (f) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };
let CFG = {}; try { CFG = JSON.parse(lerArq(new URL("./radar.json", import.meta.url))); } catch { /* sem config */ }
const URL_ = process.env.RADAR_URL || CFG.url, TOKEN = process.env.RADAR_TOKEN || lerArq(join(homedir(), ".simplaos", "token"));
const SECO = process.argv.includes("--seco");
const dirEstado = join(homedir(), ".simplaos", "sessoes");
const arqEstado = join(dirEstado, `${sid}.json`);
// Trava por sessão: dois Stops seguidos não rodam juntos. O segundo deixa um aviso e quem tem a trava roda de novo ao terminar.
const arqTrava = join(dirEstado, `${sid}.lock`), arqPendente = join(dirEstado, `${sid}.pendente`);
if (!SECO) {
  mkdirSync(dirEstado, { recursive: true });
  try { openSync(arqTrava, "wx"); }
  catch {
    let velha = false; try { velha = Date.now() - statSync(arqTrava).mtimeMs > 120000; } catch { /* sumiu */ } // processo morto: assume a trava
    if (!velha) { writeFileSync(arqPendente, ""); process.exit(0); }
    writeFileSync(arqTrava, "");
  }
}
let estado = { offset: 0, resumo: "" }, temMarcador = false;
try { if (!process.argv.includes("--do-inicio")) { estado = { ...estado, ...JSON.parse(readFileSync(arqEstado, "utf8")) }; temMarcador = true; } } catch { /* sessão nova */ }
// Sessão nova logo depois de outra na mesma pasta (o /clear troca o session_id): o Haiku recebe o resumo dela e diz se é o mesmo trabalho.
// Uma sessão paralela na mesma pasta também pode aparecer aqui; a central só junta se a anterior já estiver encerrada.
const projeto = dirname(transcript);
let anterior = null;
if (!temMarcador && !process.argv.includes("--do-inicio")) {
  try {
    for (const f of readdirSync(dirEstado)) {
      if (!f.endsWith(".json") || f === `${sid}.json`) continue;
      const m = statSync(join(dirEstado, f)).mtimeMs;
      if (Date.now() - m > 6 * 3600e3 || (anterior && anterior.m > m)) continue;
      const j = JSON.parse(readFileSync(join(dirEstado, f), "utf8"));
      if (j.projeto === projeto && j.resumo) anterior = { m, sid: f.slice(0, -5), resumo: j.resumo };
    }
  } catch { /* sem marcadores */ }
}

// Segredos e contato pessoal fora (nome de cliente passa: decisão do usuário em 10/11/2026).
export const limpar = (t = "", max = 4000) => String(t)
  .replace(/\b(sk|pk|ghp|eyJ)[\w-]{16,}/g, "[segredo]")
  .replace(/\b(senha|password|token|secret|apikey|api_key)\s*[:=]\s*\S+/gi, "$1=[segredo]")
  .replace(/\b[a-f0-9]{32,}\b/gi, "[segredo]")
  .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[cpf]")
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
  .replace(/(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, "[telefone]")
  .slice(0, max);

// Lê só o que é novo desde o marcador. Arquivo menor que o marcador = recomeçou: lê do zero.
const fd = openSync(transcript, "r");
const tam = fstatSync(fd).size;
if (estado.offset > tam) estado.offset = 0;
const buf = Buffer.alloc(tam - estado.offset);
readSync(fd, buf, 0, buf.length, estado.offset);
closeSync(fd);
const texto = buf.toString("utf8");
const fimLido = estado.offset + Buffer.byteLength(texto.slice(0, texto.lastIndexOf("\n") + 1)); // linha incompleta fica para a próxima
const linhas = texto.slice(0, texto.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// Mensagens que o Claude Code injeta como se fossem do usuário.
const AUTO = /^\s*<(browser_instruction|task-notification|ide_opened_file|ide_selection|system-reminder|local-command|command-|bash-|agent-message|user-prompt-submit-hook)/;
const textoUser = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x.type === "text").map((x) => x.text).join("\n") : "";

const t = { skills: new Set(), agentes: [], pedidos: [], textoClaude: [], acoes: [], lidos: new Set(), editados: new Set(), comandos: [], erros: 0, interrompido: false,
  compactacoes: 0, modelos: new Set(), tokens: { entrada: 0, cache_lido: 0, cache_criado: 0, saida: 0 }, inicio: null, fim: null };
const reqs = new Set();
for (const e of linhas) {
  if (e.isSidechain) continue;
  if (e.subtype === "compact_boundary") { t.compactacoes++; continue; }
  if (e.type !== "user" && e.type !== "assistant") continue;
  t.inicio ??= e.timestamp; t.fim = e.timestamp;
  if (e.type === "user") {
    if (e.isCompactSummary || e.isMeta) continue;
    const c = e.message?.content;
    if (Array.isArray(c)) for (const x of c) if (x.type === "tool_result" && x.is_error) t.erros++;
    // bloco injetado no começo do pedido (Claude in Chrome, IDE) sai; o que o dev escreveu depois fica
    const s = textoUser(c).replace(/<(browser_instruction|system-reminder|ide_opened_file|ide_selection)\b[^>]*>[\s\S]*?<\/\1>/gi, "").trim();
    if (/^\[Request interrupted by user/.test(s)) { t.interrompido = true; continue; }
    const cmd = s.match(/<command-name>\/?([^<\s]+)<\/command-name>/)?.[1]; // skill ou comando chamado pelo dev (/nome)
    if (cmd) t.skills.add(cmd);
    if (s && !AUTO.test(s) && (e.origin?.kind ?? "human") === "human") t.pedidos.push(limpar(s));
    continue;
  }
  const m = e.message || {};
  if (m.model && m.model !== "<synthetic>") t.modelos.add(m.model);
  if (m.usage && !reqs.has(e.requestId)) { // a mesma resposta vem em várias linhas (uma por bloco)
    reqs.add(e.requestId);
    t.tokens.entrada += m.usage.input_tokens || 0; t.tokens.saida += m.usage.output_tokens || 0;
    t.tokens.cache_lido += m.usage.cache_read_input_tokens || 0; t.tokens.cache_criado += m.usage.cache_creation_input_tokens || 0;
  }
  for (const b of m.content || []) {
    if (b.type === "text" && b.text.trim()) t.textoClaude.push(b.text.trim());
    if (b.type !== "tool_use") continue;
    const i = b.input || {};
    const alvo = i.file_path || i.notebook_path || i.path || i.pattern || i.url || i.description || "";
    if (/^(Read)$/.test(b.name) && i.file_path) t.lidos.add(i.file_path);
    if (/^(Edit|Write|NotebookEdit)$/.test(b.name) && (i.file_path || i.notebook_path)) t.editados.add(i.file_path || i.notebook_path);
    if (b.name === "Skill" && i.skill) t.skills.add(String(i.skill));
    if (/^(Agent|Task)$/.test(b.name)) t.agentes.push(String(i.subagent_type || "general-purpose"));
    if (/^(Bash|PowerShell)$/.test(b.name)) t.comandos.push(limpar(i.command, 200));
    t.acoes.push(`${b.name}${alvo ? ": " + limpar(alvo, 120) : /^(Bash|PowerShell)$/.test(b.name) ? ": " + limpar(i.command, 120) : ""}`);
  }
}

const novo = t.pedidos.length || t.acoes.length;
const registro = {
  session_id: sid, inicio: t.inicio, fim: t.fim,
  duracao_s: t.inicio && t.fim ? Math.round((Date.parse(t.fim) - Date.parse(t.inicio)) / 1000) : 0,
  pedidos: t.pedidos, texto_claude: limpar(t.textoClaude.join("\n\n"), 8000),
  acoes: contar(t.acoes.map((a) => a.split(":")[0])), lidos: [...t.lidos], editados: [...t.editados], comandos: t.comandos.slice(0, 40),
  erros_ferramenta: t.erros, interrompido: t.interrompido, compactacoes: t.compactacoes, modelos: [...t.modelos], tokens: t.tokens, skills: [...t.skills], agentes: contar(t.agentes),
};
function contar(xs) { const o = {}; for (const x of xs) o[x] = (o[x] || 0) + 1; return o; }

// Texto longo do Claude: começo e fim (o fim costuma ser o resumo do que ele fez).
const cortar = (s, n) => s.length <= n ? s : s.slice(0, n * 0.3) + "\n[…]\n" + s.slice(-n * 0.7);
const SCHEMA = { type: "object", required: ["resumo", "novo_assunto", "trabalho", "tipo", "resumo_turno"], properties: {
  resumo: { type: "string", description: "Resumo do assunto inteiro (o atual atualizado, ou o do assunto novo), até 200 caracteres" },
  novo_assunto: { type: "boolean", description: "true se o turno começou uma tarefa diferente do resumo atual" },
  trabalho: { type: "boolean", description: "false só para pergunta rápida ou conversa sem relação com desenvolvimento" },
  tipo: { type: "string", enum: ["feature", "debug", "refatoracao", "investigacao", "revisao", "deploy", "pergunta", "outro"] },
  resumo_turno: { type: "string", description: "O que aconteceu neste turno, até 140 caracteres" },
} };
const SISTEMA = `Você registra o trabalho de um desenvolvedor com o Claude Code, para o time ver em que cada um está.
Recebe o resumo atual do assunto e o que aconteceu desde então (pedidos do dev, texto do Claude e ações).
Escreva em português do Brasil, frases diretas, em terceira pessoa (nunca "eu"), sem julgar o dev nem o Claude, sem inventar o que não está no material.
O resumo diz a entrega principal do assunto (o que está sendo construído ou consertado e onde), não o último detalhe;
ajuste de detalhe não encolhe o resumo. Log ou erro colado: descreva pelo que indica. A pasta de trabalho do processo não é o projeto do dev: ignore-a. Responda só pelo schema.`;
const entrada = [
  anterior ? `RESUMO ATUAL DO ASSUNTO: ${anterior.resumo}\n(é da conversa anterior, que foi limpa: se este turno continua esse mesmo trabalho, novo_assunto=false; se começa outra coisa, true)`
    : `RESUMO ATUAL DO ASSUNTO: ${estado.resumo || "(nenhum: primeiro turno da sessão)"}`,
  `PEDIDOS DO DEV:\n${t.pedidos.map((p) => "- " + cortar(p, 1500)).join("\n") || "(nenhum pedido novo)"}`,
  `AÇÕES DO CLAUDE:\n${t.acoes.slice(0, 60).join("\n")}${t.acoes.length > 60 ? `\n(+${t.acoes.length - 60} ações)` : ""}`,
  `TEXTO DO CLAUDE:\n${cortar(t.textoClaude.join("\n\n"), 4000)}`,
].join("\n\n");

let ia = null, ia_ms = 0;
if (novo) {
  const t0 = Date.now();
  // Sem configurações (nem hooks, nem plugins, nem MCP), sem ferramentas e sem gravar sessão: não entra em laço com o próprio hook.
  // claude fora do PATH (extensão do VS Code, claude.cmd do npm): usa o executável que está rodando esta sessão.
  const claude = spawnSync("claude", ["--version"], { timeout: 5000, windowsHide: true }).error ? (process.env.CLAUDE_CODE_EXECPATH || "claude") : "claude";
  const r = spawnSync(claude, ["-p", "--model", "haiku", "--setting-sources", "", "--strict-mcp-config", "--tools", "",
    "--no-session-persistence", "--output-format", "json", "--system-prompt", SISTEMA, "--json-schema", JSON.stringify(SCHEMA)],
    { input: entrada, encoding: "utf8", cwd: tmpdir(), env: { ...process.env, RADAR_INTERNO: "1", ANTHROPIC_API_KEY: "" } /* chave de API no ambiente faria cobrar na API, não na assinatura */, timeout: 90000, windowsHide: true });
  ia_ms = Date.now() - t0;
  try { const j = JSON.parse(r.stdout); ia = { ...j.structured_output, tokens_ia: j.usage?.output_tokens, custo_estimado_usd: j.total_cost_usd }; }
  catch { ia = { erro: (r.stderr || r.error?.message || "sem saída").slice(0, 300) }; }
}

console.log(JSON.stringify({ novo: !!novo, lido_bytes: fimLido - estado.offset, ia_ms, ia, registro }, null, 2));
if (!SECO) {
  // Sem URL/token, sem rede ou com a IA falha, o marcador não anda: o turno é refeito no próximo Stop em vez de se perder.
  let enviado = !novo;
  if (novo && !ia?.erro && URL_ && TOKEN) {
    try {
      const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json", "x-radar-token": TOKEN }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ session_id: sid, evento: "turno", repo: process.env.RADAR_REPO || "crm (pasta mãe)", branch: process.env.RADAR_BRANCH || "",
          sessao_anterior: anterior && ia?.novo_assunto === false ? anterior.sid : undefined, ia, registro }) });
      enviado = r.ok;
    } catch { /* fica para o próximo Stop */ }
  }
  if (enviado) writeFileSync(arqEstado, JSON.stringify({ offset: fimLido, resumo: ia?.resumo || estado.resumo, projeto, atualizado: new Date().toISOString() }));
  try { unlinkSync(arqTrava); } catch { /* já sumiu */ }
  if (existsSync(arqPendente)) { // chegou outro Stop enquanto rodava
    unlinkSync(arqPendente);
    spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
}
