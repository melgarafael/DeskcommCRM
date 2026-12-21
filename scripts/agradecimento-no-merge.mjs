// O AGRADECIMENTO NO PRIMEIRO MERGE DE CADA PESSOA — UM COMENTÁRIO POR PESSOA, NUNCA POR PR.
//
// Rodado por `.github/workflows/agradecimento.yml`. Um comentário só (obrigado +
// versão + porta para a 2ª contribuição + estrela) e um grupo de controle sorteado,
// para o efeito do pedido de estrela poder ser medido.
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

export function grupoDoSorteio(login, sorteioLigado = true) {
  if (!sorteioLigado) return "estrela";
  const hash = createHash("sha256").update(login.toLowerCase()).digest("hex");
  return parseInt(hash.slice(-1), 16) % 2 === 0 ? "estrela" : "controle";
}

const antes = (a, b) => a.mergedAt < b.mergedAt || (a.mergedAt === b.mergedAt && a.numero < b.numero);

/** Dos PRs mesclados na janela, o mais antigo de cada pessoa elegível; o resto vai com o motivo. */
export function escolherCandidatos(prs, dono) {
  const pulados = [];
  const primeiro = new Map();
  for (const pr of prs) {
    if (pr.tipo === "Bot" || !LOGIN_VALIDO.test(pr.login)) {
      pulados.push({ pr, motivo: "bot" });
    } else if (pr.login.toLowerCase() === dono.toLowerCase()) {
      pulados.push({ pr, motivo: "dono do repositório" });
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

export function textoDoAgradecimento({ login, titulo, grupo }) {
  const partes = [
    `${ANCORA} grupo=${grupo} -->`,
    `@${login}, o seu PR ${emCodigo(titulo)} entrou na \`main\` — obrigado.`,
    "A mudança vai na primeira versão publicada depois deste merge.",
    // Sem ninguém atribuído, e não `good first issue`: medido em 21/12/2026, o rótulo
    // tinha 2 issues abertas contra 465 sem dono — a porta estreita dava num corredor vazio.
    "Se quiser fazer a próxima: as " +
      `[issues abertas sem ninguém atribuído](${REPO_URL}/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee) ` +
      "são suas para pegar. Comente “pego esta” na issue antes de " +
      `codar — o protocolo está em [Pegando uma issue](${REPO_URL}/blob/main/CONTRIBUTING.md#pegando-uma-issue--o-protocolo).`,
  ];
  if (grupo === "estrela") {
    partes.push(
      "Um pedido à parte, sem relação com este PR (ele já entrou, e nada aqui depende disto): se o " +
        `DeskcommCRM te serve, deixe uma estrela no repositório — é o botão **Star**, no topo de ${REPO_URL}. ` +
        "A estrela é o que faz o GitHub mostrar o projeto para mais gente. Se já deu, obrigado: não precisa fazer nada.",
    );
  }
  partes.push("Esta mensagem é automática e vai uma vez só para cada pessoa.");
  return partes.join("\n\n") + "\n";
}

// ---- daqui para baixo, só entrada e saída (gh) ----

const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");

function gh(args, entrada) {
  return execFileSync("gh", args, { encoding: "utf8", input: entrada, maxBuffer: 64 * 1024 * 1024 });
}

function buscarMesclados(q) {
  const saida = gh([
    "api", "-X", "GET", "search/issues", "--paginate", "-f", `q=${q}`, "-f", "per_page=100",
    "--jq", ".items[] | {numero: .number, login: .user.login, tipo: .user.type, mergedAt: .pull_request.merged_at, titulo: .title}",
  ]);
  return saida.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function main() {
  const { REPO, DONO, LANCAMENTO } = process.env;
  if (!REPO || !DONO || !LANCAMENTO) throw new Error("REPO, DONO e LANCAMENTO são obrigatórios");
  const ensaio = process.argv.includes("--ensaio");
  const sorteio = process.env.GRUPO_DE_CONTROLE !== "desligado";
  const agora = Date.now();
  const desde = Math.max(Date.parse(LANCAMENTO), agora - Number(process.env.JANELA_HORAS ?? 6) * 3600e3);
  const ate = agora - FOLGA_MIN * 60e3;
  if (desde >= ate) {
    console.info("janela vazia (antes do lançamento) — nada a fazer");
    return;
  }

  const prs = buscarMesclados(`repo:${REPO} is:pr is:merged base:main merged:${iso(desde)}..${iso(ate)}`);
  const { candidatos, pulados } = escolherCandidatos(prs, DONO);
  for (const { pr, motivo } of pulados) console.info(`#${pr.numero} @${pr.login}: pula — ${motivo}`);

  for (const pr of candidatos) {
    // Falha de leitura aborta (execFileSync lança): postar sem saber se já há
    // agradecimento duplica, e vermelho visível vale mais que comentário em dobro.
    const corpos = gh(["api", "--paginate", `repos/${REPO}/issues/${pr.numero}/comments?per_page=100`, "--jq", ".[].body | @json"])
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) ?? "");
    if (jaAgradecido(corpos)) {
      console.info(`#${pr.numero} @${pr.login}: pula — já agradecido`);
      continue;
    }
    const anterior = mergeAnterior(
      pr,
      buscarMesclados(`repo:${REPO} is:pr is:merged author:${pr.login} merged:${iso(LANCAMENTO)}..${iso(pr.mergedAt)}`),
    );
    if (anterior) {
      console.info(`#${pr.numero} @${pr.login}: pula — já teve merge desde o lançamento (#${anterior.numero})`);
      continue;
    }
    const grupo = grupoDoSorteio(pr.login, sorteio);
    console.info(`#${pr.numero} @${pr.login}: COMENTA — grupo ${grupo}`);
    if (ensaio) continue;
    const corpo = JSON.stringify({ body: textoDoAgradecimento({ login: pr.login, titulo: pr.titulo, grupo }) });
    console.info(gh(["api", "--method", "POST", `repos/${REPO}/issues/${pr.numero}/comments`, "--input", "-", "--jq", ".html_url"], corpo).trim());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
