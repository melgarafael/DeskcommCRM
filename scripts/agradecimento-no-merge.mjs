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
// "a de menor closed_at" não basta sozinho — por isso a issue olha também a âncora nas
// outras issues da pessoa.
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

/** Issue fechada como resolvida, aberta por quem é de fora: a única que gera agradecimento. */
export function relatoAtendido(issue) {
  return issue.estado === "completed" && !DA_CASA.has(issue.associacao) && !issue.rotulos.some((r) => SEM_CONSERTO.has(r));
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

/**
 * A decisão do PR — a única coisa que vira comentário. `ler` traz o que só o GitHub sabe, sob demanda:
 *   corpos(numero)      → comentários de um PR ou issue
 *   mergesDaPessoa()    → merges da pessoa desde o lançamento até este PR
 *   relatosDaPessoa()   → issues resolvidas da pessoa desde o lançamento
 * Devolve `{ motivo }` quando pula, `{ grupo }` quando comenta.
 */
export function decidirPr(pr, ler, sorteioLigado = true) {
  if (jaAgradecido(ler.corpos(pr.numero))) return { motivo: "já agradecido" };
  const anterior = mergeAnterior(pr, ler.mergesDaPessoa());
  if (anterior) return { motivo: `já teve merge desde o lançamento (#${anterior.numero})` };
  const porIssue = ler.relatosDaPessoa().find((i) => jaAgradecido(ler.corpos(i.numero)));
  if (porIssue) return { motivo: `já agradecido na issue #${porIssue.numero}` };
  return { grupo: grupoDoSorteio(pr.login, sorteioLigado) };
}

/**
 * A decisão da issue. Além de `corpos` e `relatosDaPessoa`:
 *   temPrMesclado()     → a pessoa tem PR mesclado desde o lançamento (a vez é do outro caminho)
 */
export function decidirIssue(issue, ler, sorteioLigado = true) {
  if (jaAgradecido(ler.corpos(issue.numero))) return { motivo: "já agradecido" };
  const relatos = ler.relatosDaPessoa();
  const anterior = mergeAnterior(issue, relatos);
  if (anterior) return { motivo: `já teve relato resolvido desde o lançamento (#${anterior.numero})` };
  if (ler.temPrMesclado()) return { motivo: "tem PR mesclado desde o lançamento, é da vez do agradecimento de PR" };
  const outra = relatos.find((i) => i.numero !== issue.numero && jaAgradecido(ler.corpos(i.numero)));
  if (outra) return { motivo: `já agradecido na issue #${outra.numero}` };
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

function gh(args, entrada) {
  return execFileSync("gh", args, { encoding: "utf8", input: entrada, maxBuffer: 64 * 1024 * 1024 });
}

function buscarMesclados(q) {
  const saida = gh([
    "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=${q}`, "-f", "per_page=100",
    "--jq", ".items[] | {numero: .number, login: .user.login, tipo: .user.type, mergedAt: .pull_request.merged_at, titulo: .title, associacao: .author_association}",
  ]);
  return saida.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function buscarFechadas(q) {
  const saida = gh([
    "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=${q}`, "-f", "per_page=100",
    "--jq", ".items[] | {numero: .number, login: .user.login, tipo: .user.type, closedAt: .closed_at, titulo: .title, estado: .state_reason, associacao: .author_association, rotulos: [.labels[].name]}",
  ]);
  return saida.split("\n").filter(Boolean).map((l) => JSON.parse(l));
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

function agradecerPrs({ REPO, DONO, LANCAMENTO }, prs, sorteio, ensaio, agora) {
  const { candidatos, pulados } = escolherCandidatos(prs, DONO);
  for (const { pr, motivo } of pulados) console.info(`#${pr.numero} @${pr.login}: pula — ${motivo}`);

  for (const pr of candidatos) {
    const r = decidirPr(
      pr,
      {
        corpos: (n) => corposDe(REPO, n),
        mergesDaPessoa: () =>
          buscarMesclados(`repo:${REPO} is:pr is:merged author:${pr.login} merged:${iso(LANCAMENTO)}..${iso(pr.mergedAt)}`),
        relatosDaPessoa: () => relatosDaPessoa(REPO, pr.login, LANCAMENTO, agora),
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
  const { candidatos, pulados } = escolherCandidatos(issues.filter(relatoAtendido), DONO);
  for (const { pr: issue, motivo } of pulados) console.info(`issue #${issue.numero} @${issue.login}: pula — ${motivo}`);

  for (const issue of candidatos) {
    const alvo = `issue #${issue.numero} @${issue.login}`;
    // Um relatos() por candidato: a decisão chama duas vezes, a busca roda uma.
    let relatos;
    const r = decidirIssue(
      issue,
      {
        corpos: (n) => corposDe(REPO, n),
        relatosDaPessoa: () => (relatos ??= relatosDaPessoa(REPO, issue.login, LANCAMENTO, agora)),
        temPrMesclado: () =>
          buscarMesclados(`repo:${REPO} is:pr is:merged author:${issue.login} merged:${iso(LANCAMENTO)}..${iso(agora)}`).length > 0,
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

function main() {
  const env = process.env;
  const { REPO, DONO, LANCAMENTO } = env;
  if (!REPO || !DONO || !LANCAMENTO) throw new Error("REPO, DONO e LANCAMENTO são obrigatórios");
  const ensaio = process.argv.includes("--ensaio");
  const sorteio = env.GRUPO_DE_CONTROLE !== "desligado";
  const agora = Date.now();
  const janela = janelaDaRodada({ agora, lancamento: LANCAMENTO, horas: Number(env.JANELA_HORAS ?? 6) });
  if (!janela) {
    console.info("janela vazia (antes do lançamento) — nada a fazer");
    return;
  }
  const { desde, ate } = janela;

  const prs = buscarMesclados(`repo:${REPO} is:pr is:merged base:main merged:${iso(desde)}..${iso(ate)}`);
  const issues = buscarFechadas(`repo:${REPO} is:issue is:closed reason:completed closed:${iso(desde)}..${iso(ate)}`);
  // PR primeiro: quem tem as duas portas na mesma rodada é agradecido no PR, e a issue vê a âncora.
  agradecerPrs({ REPO, DONO, LANCAMENTO }, prs, sorteio, ensaio, agora);
  agradecerIssues({ REPO, DONO, LANCAMENTO }, issues, sorteio, ensaio, agora);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
