/**
 * #6128 — O JOB RETIDO NÃO É JOB VENCIDO.
 *
 * ## O defeito que este gate tranca
 *
 * Quando o canal cai, a retenção tira o job da fila SEM perdê-lo: guarda o
 * horário original em `held_run_after` e escreve `run_after = 'infinity'`
 * (`session-watchdog.ts` e a retenção do claim). A busca da rajada já excluía o
 * job retido; o UPDATE que estende a janela, não. Se a retenção caísse entre a
 * busca e o UPDATE, o job continuava retido — e recusado pelo claim — mas com um
 * horário FINITO na coluna. Vencido esse horário, o relógio do worker
 * (`faltaParaOProximoJob`) respondia 0 ms, o claim voltava vazio e o worker dava
 * a volta a cada `QUEUE_CLAIM_RETRY_INTERVAL_MS` (250 ms) até o canal voltar.
 *
 * É eficiência, não entrega: a mensagem nova viaja de carona no job retido e o
 * turno lê o histórico inteiro, então nada se perde nem sai em dobro. O conserto
 * não pode mudar esse contrato — e não muda: ele só impede que o retido seja
 * contado como trabalho a fazer.
 *
 * ## Por que o gate é TEXTUAL, e onde a semântica é medida
 *
 * Este arquivo é uma CERCA (`--project cercas`): roda em `node`, sem banco. O que
 * ele pode provar é a parte que o defeito era de fato — a ASSIMETRIA entre as
 * consultas, que nasce de a marca do retido estar escrita à mão em cada uma. Ele
 * cobra que exista UMA régua (`queue.ts`) e que o par consulta↔retenção a use
 * dos dois lados: relógio, busca da rajada, UPDATE da janela, claim, janela de
 * resposta e liberação.
 *
 * A semântica contra Postgres de verdade — job retido com `run_after` finito não
 * conta como vencido, e volta a ser elegível UMA vez quando o canal volta — está
 * em `tests/invariants/fila-retida-nao-gira-o-relogio.test.ts`, que roda via
 * `pnpm test:db`. Um sem o outro não fecha: o textual pega o sétimo sítio que
 * nascer com a marca escrita à mão; o de banco pega o SQL que "parece certo" e
 * devolve o número errado.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");

function fonte(caminho: string): string {
  return readFileSync(join(RAIZ, caminho), "utf8");
}

/**
 * Fonte sem comentário — a varredura é do CÓDIGO.
 *
 * A documentação cita a marca entre crases (`held_run_after`) de propósito, e
 * cobrar dela seria reprovar a explicação do defeito. O que não pode existir aos
 * montes é o LITERAL num predicado.
 */
function codigo(caminho: string): string {
  return fonte(caminho)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** O corpo de uma constante de SQL (`const NOME = \`...\`;`), sem as crases. */
function sqlDe(arquivo: string, nome: string): string {
  const achado = new RegExp(`const ${nome} = \`([\\s\\S]*?)\`;`).exec(fonte(arquivo));
  if (achado === null) throw new Error(`${nome} não existe em ${arquivo}`);
  return achado[1]!;
}

/** Todo `.ts` de produção sob `lib/` — teste fica de fora (ele cita a marca). */
function arquivosDeProducao(dir = "lib"): string[] {
  return readdirSync(join(RAIZ, dir), { withFileTypes: true }).flatMap((entrada) => {
    const caminho = `${dir}/${entrada.name}`;
    if (entrada.isDirectory()) return arquivosDeProducao(caminho);
    if (!entrada.name.endsWith(".ts") || entrada.name.endsWith(".test.ts")) return [];
    return [caminho];
  });
}

const FILA = "lib/agent-engine/queue/queue.ts";
const DEBOUNCE = "lib/agent-engine/edge/crm/debounce.ts";
const WATCHDOG = "lib/agent-engine/edge/crm/session-watchdog.ts";
const ADIADOS = "lib/agent-engine/pacing/adiados-da-janela.ts";

describe("job-retido-nao-parece-vencido", () => {
  it("retido não é vencido, e volta a ser elegível quando o canal volta", () => {
    const fila = fonte(FILA);

    // ── 1. A régua é UMA, e o relógio lê a régua — não a coluna crua. ──────
    //
    // No defeito, o relógio perguntava `min(run_after)`: para o job retido isso
    // é o horário que a extensão deixou ali, não o `'infinity'` que a retenção
    // prometeu. Por isso ele respondia 0 ms.
    const relogio = sqlDe(FILA, "SQL_FALTA_PARA_O_PROXIMO_JOB");
    expect(relogio).toContain("min(${runAfterVigenteSql()})");
    expect(relogio).not.toContain("min(run_after)");

    // A régua do horário vigente: retido vale `'infinity'` — a MESMA constante
    // que a retenção escreve na coluna (claim e watchdog). É essa igualdade
    // literal que faz os dois lados falarem do mesmo instante.
    const vigente = /export function runAfterVigenteSql[\s\S]*?\n}/.exec(fila)?.[0] ?? "";
    expect(vigente).toContain("then ${RUN_AFTER_DO_RETIDO}");
    expect(vigente).toContain("else ${coluna(alias, 'run_after')}");
    const claim = sqlDe(FILA, "CLAIM_SQL");
    expect(claim).toContain("run_after = ${RUN_AFTER_DO_RETIDO}");
    expect(fonte(WATCHDOG)).toContain("run_after = ${RUN_AFTER_DO_RETIDO}");

    // ── 2. A extensão da janela não mexe em job retido. ────────────────────
    //
    // A MESMA guarda da busca (`jobNaoRetidoSql()`), e não uma condição
    // parecida escrita à mão: era exatamente a diferença entre as duas que
    // deixava a corrida com a retenção devolver horário finito ao job retido.
    const busca = sqlDe(DEBOUNCE, "SQL_JOB_PARA_COALESCER");
    const extensao = sqlDe(DEBOUNCE, "SQL_ESTENDER_JANELA");
    expect(busca).toContain("and ${jobNaoRetidoSql()}");
    expect(extensao).toContain("and ${jobNaoRetidoSql()}");

    // E, com a guarda no UPDATE, a extensão só afirma o horário novo quando
    // alguma linha andou: `rowCount = 0` é justamente a corrida perdida para o
    // hold, e `janelaEstendidaAte` não pode mentir sobre ela.
    const debounce = fonte(DEBOUNCE);
    expect(debounce).toMatch(/rowCount[\s\S]{0,80}return \{ ate: null \}/);

    // ── 3. A volta do canal devolve a elegibilidade UMA vez. ───────────────
    //
    // A liberação grava de volta o horário guardado e APAGA a marca na mesma
    // escrita; como ela exige a marca e o `pending`, a segunda passada não casa
    // — o job volta a ser elegível exatamente uma vez, e não uma vez por tick.
    const watchdog = fonte(WATCHDOG);
    expect(watchdog).toContain("set run_after = (j.payload->>'${MARCADOR_DE_RETENCAO}')::timestamptz");
    expect(watchdog).toContain(
      "payload = j.payload - '${MARCADOR_DE_RETENCAO}' - '${MARCADOR_DO_CANAL_RETIDO}'",
    );
    const liberacao =
      /const release = await client\.query<JobLiberado>\(\s*`([\s\S]*?)`,/.exec(watchdog)?.[1] ?? "";
    expect(liberacao).toContain("and j.status = 'pending'");
    expect(liberacao).toContain("and ${jobRetidoSql('j')}");
  });

  it("a marca do retido é lida pela régua em TODO sítio — nenhum literal à mão", () => {
    // O sétimo sítio nasce ligado ou nasce vermelho. O literal `'held_run_after'`
    // escrito à mão numa consulta nova é como a assimetria do #6128 volta: cada
    // cópia decide sozinha o que é "retido", e uma delas esquece — foi o que
    // aconteceu com o UPDATE da janela, com a métrica de saúde do worker e com
    // o acordamento da janela de resposta.
    const comLiteral = arquivosDeProducao().filter((arquivo) =>
      /'held_run_after'|'held_channel_session_id'/.test(codigo(arquivo)),
    );
    expect(comLiteral).toEqual([FILA]);

    const fila = codigo(FILA);
    expect(fila.match(/'held_run_after'/g) ?? []).toHaveLength(1);
    expect(fila.match(/'held_channel_session_id'/g) ?? []).toHaveLength(1);
    expect(fila).toContain("export function jobRetidoSql");
    expect(fila).toContain("export function jobNaoRetidoSql");
    expect(fila).toContain("export function runAfterVigenteSql");

    // Os quatro vizinhos do par consulta↔retenção usam a régua.
    for (const arquivo of [DEBOUNCE, WATCHDOG, ADIADOS]) {
      expect(fonte(arquivo), `${arquivo} precisa usar a régua do retido`).toMatch(
        /job(?:Nao)?RetidoSql\(/,
      );
    }
    // E o aquecimento da janela de resposta não pode voltar a acordar retido.
    const predicado = /const PREDICADO_ADIADO_PELA_JANELA_DE_RESPOSTA = `([\s\S]*?)`;/.exec(
      fonte(ADIADOS),
    )?.[1];
    expect(predicado).toContain("and ${jobNaoRetidoSql()}");
  });
});
