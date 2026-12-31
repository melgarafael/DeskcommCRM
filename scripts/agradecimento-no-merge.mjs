// O AGRADECIMENTO NO PRIMEIRO MERGE (OU NA PRIMEIRA ISSUE RESOLVIDA) DE CADA PESSOA — UM COMENTÁRIO POR PESSOA, NUNCA POR PR NEM POR ISSUE.
//
// Rodado por `.github/workflows/agradecimento.yml`. Um comentário só (obrigado +
// versão + porta para a 2ª contribuição + estrela) e um grupo de controle sorteado,
// para o efeito do pedido de estrela poder ser medido.
//
// ## Quem relata e é atendido também é agradecido — pela MESMA memória
//
// Issue fechada como `completed` (nunca `not_planned` nem duplicada) por quem não é da
// casa (dono, membro, colaborador com escrita) e que foi aberta por uma pessoa. A
// memória é a mesma do PR: a âncora no comentário. O que somam as duas portas:
//   - a issue só agradece quem NÃO teve PR mesclado desde `LANCAMENTO` (esse é da vez do
//     outro caminho) e cuja issue é a de menor `closed_at` da pessoa;
//   - o PR só agradece quem NÃO tem a âncora em nenhuma issue sua.
// Assim, quem chegou por uma porta e depois por outra recebe UM comentário, não dois.
// Diferença para o PR: `closed_at` muda se a issue for reaberta e fechada de novo, então
// "a de menor closed_at" não basta sozinho.
//
// ## Memória e elegibilidade são duas leituras, e não se misturam
//
//   - ELEGIBILIDADE (`relatoAtendido`, `relatosDaPessoa`): quem pode receber AGORA — issue
//     `completed`, sem rótulo de não-conserto, não fechada pelo próprio autor. Escolhe "a primeira".
//   - MEMÓRIA (`itensDaPessoa`): "esta pessoa já foi agradecida?" — TODA issue e PR dela tocado
//     desde o lançamento, em qualquer estado, motivo ou rótulo, procurando a âncora. Filtrar a
//     memória pela elegibilidade esquece a issue que foi agradecida e depois reaberta, rotulada
//     `duplicate` ou refechada como `not_planned`: ela sai da lista, e a pessoa seria agradecida
//     de novo. O comentário do bot atualiza `updated_at`, então a issue agradecida sempre está lá.
//
// ## Por que "uma vez por pessoa" vale sem estado guardado
//
// O PR agradecido é o de MENOR `merged_at` da pessoa desde `LANCAMENTO`. Esse PR não
// muda nunca: merge é só acréscimo, e um merge novo tem sempre `merged_at` maior. Então
// toda rodada, e toda reexecução, aponta para o MESMO PR — e a âncora nele impede o
// segundo comentário. A busca só enxerga merges já indexados; por isso a rodada não
// olha o que foi mesclado há menos de `FOLGA_MIN` minutos.
//
// O lado que falha é o do silêncio, nunca o do spam: se o relógio ficar parado mais
// que a janela, quem fez o 1º merge naquele intervalo não é agradecido depois.
//
// ## O sorteio é reproduzível por quem for medir
//
//   printf %s "<login em minúsculas>" | sha256sum | cut -c64   # par → estrela, ímpar → controle
//
// e o grupo fica no marcador invisível do próprio comentário.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const ANCORA = "<!-- agradecimento:v1";
const FOLGA_MIN = 30;
// Mesma regra de login da acolhida. `[bot]` não casa — e é por isso que ela serve
// também de guarda de bot, junto do `user.type`.
const LOGIN_VALIDO = /^[A-Za-z0-9](-?[A-Za-z0-9]){0,38}$/;
const REPO_URL = "https://github.com/melgarafael/DeskcommCRM";

// Sem ninguém atribuído, e não `good first issue`: medido em 21/12/2026, o rótulo
// tinha 2 issues abertas contra 465 sem dono — a porta estreita dava num corredor vazio.
const PROXIMA_CONTRIBUICAO =
  "Se quiser fazer a próxima: as " +
  `[issues abertas sem ninguém atribuído](${REPO_URL}/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee) ` +
  "são suas para pegar. Comente “pego esta” na issue antes de " +
  `codar — o protocolo está em [Pegando uma issue](${REPO_URL}/blob/main/CONTRIBUTING.md#pegando-uma-issue--o-protocolo).`;

const pedidoDeEstrela = (este, jaFoi) =>
  `Um pedido à parte, sem relação com ${este} (${jaFoi}, e nada aqui depende disto): se o ` +
  `DeskcommCRM te serve, deixe uma estrela no repositório — é o botão **Star**, no topo de ${REPO_URL}. ` +
  "A estrela é o que faz o GitHub mostrar o projeto para mais gente. Se já deu, obrigado: não precisa fazer nada.";

export function grupoDoSorteio(login, sorteioLigado = true) {
  if (!sorteioLigado) return "estrela";
  const hash = createHash("sha256").update(login.toLowerCase()).digest("hex");
  return parseInt(hash.slice(-1), 16) % 2 === 0 ? "estrela" : "controle";
}

// PR tem `mergedAt`; issue, `closedAt`. A régua do "mais antigo" é a mesma.
const quando = (x) => x.mergedAt ?? x.closedAt;
const antes = (a, b) => quando(a) < quando(b) || (quando(a) === quando(b) && a.numero < b.numero);

// Quem escreve na casa não é "contribuidor novo": o `deskcomm-bot` é uma conta de usuário comum
// (type User), então só a associação o separa de quem relata de fora.
const DA_CASA = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// Rótulos que dizem "não houve conserto" mesmo quando a issue foi fechada como concluída.
const SEM_CONSERTO = new Set(["duplicate", "invalid", "wontfix", "question", "triagem:recusado", "triagem:substituido"]);

const fechouSozinha = (issue, quem) => quem != null && quem.toLowerCase() === issue.login.toLowerCase();

/**
 * Issue fechada como resolvida, aberta por quem é de fora e fechada por OUTRA pessoa: a única
 * que gera agradecimento. "Obrigado, foi resolvida" não cabe a quem fechou a própria issue.
 * `fechadaPor` é o `closed_by` do REST (a busca não o traz); ausente, a issue não é excluída.
 */
export function relatoAtendido(issue) {
  return (
    issue.estado === "completed" &&
    !fechouSozinha(issue, issue.fechadaPor) &&
    !DA_CASA.has(issue.associacao) &&
    !issue.rotulos.some((r) => SEM_CONSERTO.has(r))
  );
}

/** Dos PRs mesclados na janela, o mais antigo de cada pessoa elegível; o resto vai com o motivo. */
export function escolherCandidatos(prs, dono) {
  const pulados = [];
  const primeiro = new Map();
  for (const pr of prs) {
    if (pr.tipo === "Bot" || !LOGIN_VALIDO.test(pr.login)) {
      pulados.push({ pr, motivo: "bot" });
    } else if (pr.login.toLowerCase() === dono.toLowerCase()) {
      pulados.push({ pr, motivo: "dono do repositório" });
    } else if (DA_CASA.has(pr.associacao)) {
      pulados.push({ pr, motivo: "da casa" });
    } else {
      const chave = pr.login.toLowerCase();
      const atual = primeiro.get(chave);
      if (!atual) primeiro.set(chave, pr);
      else if (antes(pr, atual)) {
        pulados.push({ pr: atual, motivo: `não é o primeiro da pessoa: #${pr.numero} antes` });
        primeiro.set(chave, pr);
      } else pulados.push({ pr, motivo: `não é o primeiro da pessoa: #${atual.numero} antes` });
    }
  }
  return { candidatos: [...primeiro.values()], pulados };
}

/** O merge anterior da mesma pessoa desde o lançamento, se houver — `null` quando este é o primeiro. */
export function mergeAnterior(pr, mergesDaPessoa) {
  return mergesDaPessoa.find((m) => m.numero !== pr.numero && antes(m, pr)) ?? null;
}

export function jaAgradecido(corpos) {
  return corpos.some((c) => c.includes(ANCORA));
}

/** Título do PR é texto de quem o abriu: em code span ele não menciona ninguém nem vira link. */
function emCodigo(texto) {
  const limpo = texto.replace(/\s+/g, " ").trim();
  const maiorCrase = Math.max(0, ...(limpo.match(/`+/g) ?? []).map((s) => s.length));
  const cerca = "`".repeat(maiorCrase + 1);
  return `${cerca} ${limpo} ${cerca}`;
}

function montar(abertura, grupo, meio, porta, pedido) {
  const partes = [`${ANCORA} grupo=${grupo} -->`, abertura, meio, porta];
  if (grupo === "estrela") partes.push(pedido);
  partes.push("Esta mensagem é automática e vai uma vez só para cada pessoa.");
  return partes.join("\n\n") + "\n";
}

export function textoDoAgradecimento({ login, titulo, grupo }) {
  return montar(
    `@${login}, o seu PR ${emCodigo(titulo)} entrou na \`main\` — obrigado.`,
    grupo,
    "A mudança vai na primeira versão publicada depois deste merge.",
    PROXIMA_CONTRIBUICAO,
    pedidoDeEstrela("este PR", "ele já entrou"),
  );
}

export function textoDoAgradecimentoDeIssue({ login, titulo, grupo }) {
  return montar(
    `@${login}, a sua issue ${emCodigo(titulo)} foi encerrada como resolvida — obrigado por ter relatado.`,
    grupo,
    // Não promete versão futura: muita issue é fechada DEPOIS de a correção já ter saído.
    `Quando a solução passa por mudança no código, ela aparece nas notas de versão, em [Releases](${REPO_URL}/releases).`,
    PROXIMA_CONTRIBUICAO,
    pedidoDeEstrela("esta issue", "ela já foi encerrada"),
  );
}

const ordem = (a, b) => (antes(a, b) ? -1 : antes(b, a) ? 1 : 0);

/**
 * A primeira issue resolvida da pessoa ANTES de `issue`, ou `null`. `fechadaPor` é preguiçoso, da mais
 * antiga para a mais nova, e para na primeira que não foi fechada pelo autor: uma pessoa com 37 issues
 * custa 1 leitura, não 37.
 */
export function relatoAnterior(issue, relatos, fechadaPor) {
  for (const r of [...relatos].sort(ordem)) {
    if (!antes(r, issue)) break;
    if (relatoAtendido({ ...r, fechadaPor: fechadaPor(r.numero) })) return r;
  }
  return null;
}

/**
 * Tira, de cada pessoa, as issues da frente fechadas por ela mesma, até a primeira que não foi — as
 * seguintes ficam como estão (já saem como "não é a primeira"), sem ler quem as fechou.
 */
export function semFechadasPeloAutor(issues, fechadaPor) {
  const comPrimeira = new Set();
  return [...issues].sort(ordem).filter((i) => {
    const pessoa = i.login.toLowerCase();
    if (comPrimeira.has(pessoa)) return true;
    if (fechouSozinha(i, fechadaPor(i.numero))) return false;
    comPrimeira.add(pessoa);
    return true;
  });
}

/** A MEMÓRIA: o primeiro item da pessoa (issue ou PR, qualquer estado) que carrega a âncora, exceto `exceto`. */
function agradecidoEm(itens, ler, exceto) {
  // Sem comentário não há âncora: pula a leitura. `find` para no primeiro achado.
  return itens.find((i) => i.numero !== exceto && i.comentarios > 0 && jaAgradecido(ler.corpos(i.numero)));
}

/**
 * A decisão do PR — a única coisa que vira comentário. `ler` traz o que só o GitHub sabe, sob demanda:
 *   corpos(numero)      → comentários de um PR ou issue
 *   mergesDaPessoa()    → merges da pessoa desde o lançamento até este PR (elegibilidade)
 *   itensDaPessoa()     → TODO item da pessoa tocado desde o lançamento, sem filtro (memória)
 * Devolve `{ motivo }` quando pula, `{ grupo }` quando comenta.
 */
export function decidirPr(pr, ler, sorteioLigado = true) {
  if (jaAgradecido(ler.corpos(pr.numero))) return { motivo: "já agradecido" };
  const anterior = mergeAnterior(pr, ler.mergesDaPessoa());
  if (anterior) return { motivo: `já teve merge desde o lançamento (#${anterior.numero})` };
  const onde = agradecidoEm(ler.itensDaPessoa(), ler, pr.numero);
  if (onde) return { motivo: `já agradecido em #${onde.numero}` };
  return { grupo: grupoDoSorteio(pr.login, sorteioLigado) };
}

/**
 * A decisão da issue. Além de `corpos` e `itensDaPessoa` (a memória, como no PR):
 *   relatosDaPessoa()   → issues resolvidas da pessoa desde o lançamento, SEM `fechadaPor` (elegibilidade: qual é a primeira)
 *   fechadaPor(numero)  → quem fechou a issue (`closed_by`; a busca não traz), lido só quando preciso
 *   temPrMesclado()     → a pessoa tem PR mesclado desde o lançamento (a vez é do outro caminho)
 */
export function decidirIssue(issue, ler, sorteioLigado = true) {
  if (jaAgradecido(ler.corpos(issue.numero))) return { motivo: "já agradecido" };
  const relatos = ler.relatosDaPessoa();
  const anterior = relatoAnterior(issue, relatos, ler.fechadaPor);
  if (anterior) return { motivo: `já teve relato resolvido desde o lançamento (#${anterior.numero})` };
  if (ler.temPrMesclado()) return { motivo: "tem PR mesclado desde o lançamento, é da vez do agradecimento de PR" };
  const onde = agradecidoEm(ler.itensDaPessoa(), ler, issue.numero);
  if (onde) return { motivo: `já agradecido em #${onde.numero}` };
  return { grupo: grupoDoSorteio(issue.login, sorteioLigado) };
}

/** A janela que a rodada olha, ou `null` quando ainda é antes do lançamento. */
export function janelaDaRodada({ agora, lancamento, horas = 6 }) {
  const desde = Math.max(Date.parse(lancamento), agora - horas * 3600e3);
  const ate = agora - FOLGA_MIN * 60e3;
  return desde >= ate ? null : { desde, ate };
}

// ---- daqui para baixo, só entrada e saída (gh) ----

const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");

function ghReal(args, entrada) {
  return execFileSync("gh", args, { encoding: "utf8", input: entrada, maxBuffer: 64 * 1024 * 1024 });
}
const dormirReal = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let gh = ghReal;
let dormir = dormirReal;

/** Troca o `gh` e a pausa (os testes injetam um GitHub de mentira); devolve quem desfaz. */
export function injetar({ gh: novoGh, dormir: novoDormir }) {
  const [antigoGh, antigoDormir] = [gh, dormir];
  [gh, dormir] = [novoGh ?? gh, novoDormir ?? dormir];
  buscasFeitas = 0;
  fechadores.clear();
  return () => {
    [gh, dormir] = [antigoGh, antigoDormir];
  };
}

// ponytail: a API de busca aceita 30 por minuto; 2,1 s entre buscas dá no máximo ~28/min. A rodada de pico
// faz ~40 buscas (~85 s). Teto: ~100 buscas por rodada (210 s de pausa, sobrando ~90 s para as chamadas em
// si dentro do `timeout-minutes` de 5 min do job). Acima disso, ou com `--paginate` devolvendo várias
// páginas por busca, troque a pausa por um balde de fichas. Ser morto no meio da rodada é seguro: o
// comentário carrega a âncora, então a rodada seguinte não repete o que já foi postado.
export const PAUSA_ENTRE_BUSCAS_MS = 2100;
let buscasFeitas = 0;
function busca(args) {
  if (buscasFeitas++ > 0) dormir(PAUSA_ENTRE_BUSCAS_MS);
  return gh(args);
}

const linhasJson = (saida) => saida.split("\n").filter(Boolean).map((l) => JSON.parse(l));

function buscarMesclados(q) {
  return linhasJson(
    busca([
      "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=${q}`, "-f", "per_page=100",
      "--jq", ".items[] | {numero: .number, login: .user.login, tipo: .user.type, mergedAt: .pull_request.merged_at, titulo: .title, associacao: .author_association}",
    ]),
  );
}

/** Só interessa se existe ao menos um: uma página de um item, sem `--paginate`. */
function existeMesclado(q) {
  return Number(busca(["api", "-X", "GET", "search/issues", "-f", `q=${q}`, "-f", "per_page=1", "--jq", ".total_count"]).trim()) > 0;
}

/** Todo item (issue ou PR) da pessoa tocado desde o lançamento, em qualquer estado: só o que a memória precisa. */
function itensDaPessoa(repo, login, lancamento) {
  return linhasJson(
    busca([
      "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=repo:${repo} author:${login} updated:>=${iso(lancamento)}`, "-f", "per_page=100",
      "--jq", ".items[] | {numero: .number, comentarios: .comments}",
    ]),
  );
}

function buscarFechadas(q) {
  return linhasJson(
    busca([
      "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=${q}`, "-f", "per_page=100",
      "--jq", ".items[] | {numero: .number, login: .user.login, tipo: .user.type, closedAt: .closed_at, titulo: .title, estado: .state_reason, associacao: .author_association, rotulos: [.labels[].name]}",
    ]),
  );
}

// A busca não traz `closed_by`: um GET por issue, e só quando a decisão precisa dele (uma vez por rodada).
const fechadores = new Map();
function fechadaPor(repo, numero) {
  if (!fechadores.has(numero)) {
    fechadores.set(numero, gh(["api", `repos/${repo}/issues/${numero}`, "--jq", ".closed_by.login // empty"]).trim() || null);
  }
  return fechadores.get(numero);
}

// Falha de leitura aborta (execFileSync lança): postar sem saber se já há
// agradecimento duplica, e vermelho visível vale mais que comentário em dobro.
function corposDe(repo, numero) {
  return gh(["api", "--paginate", `repos/${repo}/issues/${numero}/comments?per_page=100`, "--jq", ".[].body | @json"])
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) ?? "");
}

function comentar(repo, numero, corpo) {
  console.info(gh(["api", "--method", "POST", `repos/${repo}/issues/${numero}/comments`, "--input", "-", "--jq", ".html_url"], JSON.stringify({ body: corpo })).trim());
}

/** Issues resolvidas da pessoa desde o lançamento, até `ate` (inclusive as que vieram depois da issue em exame). */
function relatosDaPessoa(repo, login, lancamento, ate) {
  return buscarFechadas(`repo:${repo} is:issue is:closed reason:completed author:${login} closed:${iso(lancamento)}..${iso(ate)}`).filter(relatoAtendido);
}

function agradecerPrs({ REPO, DONO, LANCAMENTO }, prs, sorteio, ensaio) {
  const { candidatos, pulados } = escolherCandidatos(prs, DONO);
  for (const { pr, motivo } of pulados) console.info(`#${pr.numero} @${pr.login}: pula — ${motivo}`);

  for (const pr of candidatos) {
    const r = decidirPr(
      pr,
      {
        corpos: (n) => corposDe(REPO, n),
        mergesDaPessoa: () =>
          buscarMesclados(`repo:${REPO} is:pr is:merged author:${pr.login} merged:${iso(LANCAMENTO)}..${iso(pr.mergedAt)}`),
        itensDaPessoa: () => itensDaPessoa(REPO, pr.login, LANCAMENTO),
      },
      sorteio,
    );
    if (r.motivo) {
      console.info(`#${pr.numero} @${pr.login}: pula — ${r.motivo}`);
      continue;
    }
    console.info(`#${pr.numero} @${pr.login}: COMENTA — grupo ${r.grupo}`);
    if (!ensaio) comentar(REPO, pr.numero, textoDoAgradecimento({ login: pr.login, titulo: pr.titulo, grupo: r.grupo }));
  }
}

function agradecerIssues({ REPO, DONO, LANCAMENTO }, issues, sorteio, ensaio, agora) {
  const elegiveis = semFechadasPeloAutor(issues.filter(relatoAtendido), (n) => fechadaPor(REPO, n));
  const { candidatos, pulados } = escolherCandidatos(elegiveis, DONO);
  for (const { pr: issue, motivo } of pulados) console.info(`issue #${issue.numero} @${issue.login}: pula — ${motivo}`);

  for (const issue of candidatos) {
    const alvo = `issue #${issue.numero} @${issue.login}`;
    const r = decidirIssue(
      issue,
      {
        corpos: (n) => corposDe(REPO, n),
        relatosDaPessoa: () => relatosDaPessoa(REPO, issue.login, LANCAMENTO, agora),
        fechadaPor: (n) => fechadaPor(REPO, n),
        itensDaPessoa: () => itensDaPessoa(REPO, issue.login, LANCAMENTO),
        temPrMesclado: () => existeMesclado(`repo:${REPO} is:pr is:merged author:${issue.login} merged:${iso(LANCAMENTO)}..${iso(agora)}`),
      },
      sorteio,
    );
    if (r.motivo) {
      console.info(`${alvo}: pula — ${r.motivo}`);
      continue;
    }
    console.info(`${alvo}: COMENTA — grupo ${r.grupo}`);
    if (!ensaio) comentar(REPO, issue.numero, textoDoAgradecimentoDeIssue({ login: issue.login, titulo: issue.titulo, grupo: r.grupo }));
  }
}

/** Uma rodada. Exportada para os testes a exercitarem contra um `gh` de mentira (ver `injetar`). */
export function rodar({ env, ensaio, agora }) {
  const { REPO, DONO, LANCAMENTO } = env;
  if (!REPO || !DONO || !LANCAMENTO) throw new Error("REPO, DONO e LANCAMENTO são obrigatórios");
  const sorteio = env.GRUPO_DE_CONTROLE !== "desligado";
  const janela = janelaDaRodada({ agora, lancamento: LANCAMENTO, horas: Number(env.JANELA_HORAS ?? 6) });
  if (!janela) {
    console.info("janela vazia (antes do lançamento) — nada a fazer");
    return;
  }
  const { desde, ate } = janela;

  const prs = buscarMesclados(`repo:${REPO} is:pr is:merged base:main merged:${iso(desde)}..${iso(ate)}`);
  const issues = buscarFechadas(`repo:${REPO} is:issue is:closed reason:completed closed:${iso(desde)}..${iso(ate)}`);
  // PR primeiro: quem tem as duas portas na mesma rodada é agradecido no PR, e a issue vê a âncora.
  agradecerPrs({ REPO, DONO, LANCAMENTO }, prs, sorteio, ensaio);
  agradecerIssues({ REPO, DONO, LANCAMENTO }, issues, sorteio, ensaio, agora);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  rodar({ env: process.env, ensaio: process.argv.includes("--ensaio"), agora: Date.now() });
}
