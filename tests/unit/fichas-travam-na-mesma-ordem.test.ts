/**
 * DESCARTE E FUSÃO TRAVAM CONTATO E JOB NA MESMA ORDEM (#6126).
 *
 * ─── O defeito, como o relato o mediu ────────────────────────────────────────
 *
 * O descarte do follow-up travava o JOB (`select … for update` em `job_queue`)
 * e só depois pedia o CONTATO — a linha do tempo tem FK para `contacts` e a
 * chave é conferida no `insert`. A fusão (`fn_mesclar_contatos`) faz o inverso:
 * segura os CONTATOS e, no repontamento das FKs, pede `job_queue.contact_id`.
 * Sobre a MESMA ficha as duas fecham o ciclo AB-BA e o Postgres derruba uma com
 * `40P01` no `update job_queue set contact_id`. Quem escolhe a vítima é o
 * Postgres: derrubada a fusão, ela é desfeita inteira e quem clicou repete;
 * derrubado o descarte, ele commita SEM aviso e SEM linha do tempo (as duas
 * escritas do rastro rodam em savepoint que engole o erro) e só sobra o `warn`.
 *
 * ─── O que estes testes medem ──────────────────────────────────────────────
 *
 * A ORDEM DAS TRAVAS no fonte, dos dois lados:
 *
 *   · `lib/atendimento/descartar-followup-obsoleto.ts` — o mutex da ficha
 *     (`fn_service_lock`) antes do `for update` no job, e o rastro escrito no
 *     MESMO contato que o mutex protege;
 *   · `fn_mesclar_contatos` no `supabase/baseline.sql` (a última definição, a
 *     vigente) — o mutex de TODAS as fichas antes de qualquer row lock, o
 *     contato antes da conversa e o repontamento do job no fim.
 *
 * Uma cerca de fonte, e não um teste de banco: `40P01` só aparece com duas
 * sessões reais (é o `pnpm test:db`, `tests/invariants/**`), e o CI não roda a
 * suíte de banco em todo PR. O que esta cerca garante é que a ORDEM não volte
 * atrás num merge — que foi exatamente como o ciclo nasceu (#2884 e #6025
 * consertaram o mesmo par em outros dois caminhos). A medição com Postgres real
 * é a do corpo do PR.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const DESCARTE = readFileSync(join(RAIZ, "lib/atendimento/descartar-followup-obsoleto.ts"), "utf8");
const BASELINE = readFileSync(join(RAIZ, "supabase/baseline.sql"), "utf8");

/** Posição do padrão a partir de `desde`; `-1` quando não existe. */
function posicao(fonte: string, padrao: RegExp, desde = 0): number {
  const achado = padrao.exec(fonte.slice(desde));
  return achado ? desde + achado.index : -1;
}

/** Posição que a cerca PRECISA achar: sem ela não há o que medir. */
function exigirPosicao(fonte: string, padrao: RegExp, rotulo: string, desde = 0): number {
  const em = posicao(fonte, padrao, desde);
  expect(em, `a cerca não achou ${rotulo}`).toBeGreaterThanOrEqual(0);
  return em;
}

/**
 * O corpo VIGENTE de `fn_mesclar_contatos`: a ÚLTIMA definição do baseline (o
 * apêndice recebe uma por migration que a reescreve). Ler a primeira daria a
 * versão de 2026-09 e a cerca estaria medindo história, não a função de hoje.
 */
function corpoVigenteDaFusao(): string {
  const marca = /create or replace function public\.fn_mesclar_contatos\(/gi;
  let ultima = -1;
  for (let m = marca.exec(BASELINE); m !== null; m = marca.exec(BASELINE)) ultima = m.index;
  expect(ultima, "o baseline tem de definir fn_mesclar_contatos").toBeGreaterThan(0);
  // O corpo acaba no primeiro fecho de dollar-quote da função; sem o recorte, a
  // varredura entraria na função seguinte do apêndice e acharia âncora alheia.
  const fechos = ["$$;", "$function$;", "$body$;"]
    .map((fecho) => BASELINE.indexOf(fecho, ultima))
    .filter((fim) => fim > ultima);
  return BASELINE.slice(ultima, fechos.length > 0 ? Math.min(...fechos) : undefined);
}

describe("fichas-travam-na-mesma-ordem", () => {
  it("descarte e fusão travam contato e job na mesma ordem", () => {
    const fusao = corpoVigenteDaFusao();

    // ── A fusão: mutex de cada ficha → contatos → conversas → repontamento ──
    const mutexDaFusao = exigirPosicao(
      fusao,
      /for v_service_contact in select distinct id from unnest\(array\[p_contato_principal\]\|\|p_contatos_secundarios\)[\s\S]{0,200}?perform public\.fn_service_lock\(p_organization_id,v_service_contact\);/,
      "o mutex de cada ficha em fn_mesclar_contatos",
    );
    const contatosDaFusao = exigirPosicao(
      fusao,
      /perform 1 from public\.contacts\s+where id = any\(array\[p_contato_principal\]/,
      "o `for update` nos contatos da fusão",
      mutexDaFusao,
    );
    const conversasDaFusao = exigirPosicao(
      fusao,
      /for no key update;/,
      "o `for no key update` nas conversas da fusão",
      contatosDaFusao,
    );
    const jobDaFusao = exigirPosicao(
      fusao,
      /'update %I\.%I set %I = \$1 where %I = any\(\$2\)%s'/,
      "o repontamento das FKs (job_queue.contact_id) da fusão",
    );

    // ── O descarte: mutex da ficha → job → rastro ──────────────────────────
    // A ordem se mede na TRANSAÇÃO: a chamada do mutex, e não o texto do
    // `select fn_service_lock` do auxiliar (que mora depois, no arquivo).
    const mutexDoDescarte = posicao(
      DESCARTE,
      /await travarAContatoAntesDoJob\(tx, job\.organization_id, contatoDoClaim\);/,
    );
    const sqlDoMutex = posicao(DESCARTE, /select public\.fn_service_lock\(\$1::uuid,\$2::uuid\)/);
    const jobDoDescarte = exigirPosicao(
      DESCARTE,
      /from job_queue[\s\S]*?for update`/,
      "o `for update` no job do descarte",
    );
    const rastroDoDescarte = exigirPosicao(
      DESCARTE,
      /registrarRetornoDescartado\(/,
      "a escrita do rastro no descarte",
    );

    // A fusão é a referência, e a ordem dela é a canônica: mutex antes de tudo.
    expect(mutexDaFusao, "a fusão perdeu o `fn_service_lock` antes dos row locks").toBeLessThan(
      contatosDaFusao,
    );

    // O descarte tem de estar na MESMA ordem: contato (mutex) antes do job.
    // Sem o mutex — ou com ele DEPOIS do `for update` —, o `for update` no job
    // é o primeiro lock da transação e o ciclo AB-BA está de volta: é o 40P01
    // no `update job_queue set contact_id` da fusão.
    expect(
      mutexDoDescarte,
      "o descarte não pega o mutex da ficha (`fn_service_lock`) antes do job: travando o JOB " +
        "primeiro, ele fecha a ordem invertida de `fn_mesclar_contatos` e o Postgres " +
        "derruba um dos dois com 40P01 no `update job_queue set contact_id`",
    ).toBeGreaterThanOrEqual(0);
    expect(sqlDoMutex, "o mutex tem de ser o advisory `fn_service_lock` do banco").toBeGreaterThanOrEqual(0);
    expect(
      mutexDoDescarte,
      "o descarte pega o JOB antes do mutex da ficha: é a ordem invertida de " +
        "`fn_mesclar_contatos`, e sobre a mesma ficha o Postgres derruba um dos dois com 40P01",
    ).toBeLessThan(jobDoDescarte);

    const ordemDaFusao = [
      ["contato: mutex", mutexDaFusao],
      ["contato: linha", contatosDaFusao],
      ["conversa: linha", conversasDaFusao],
      ["job: repontamento", jobDaFusao],
    ]
      .sort((a, b) => (a[1] as number) - (b[1] as number))
      .map(([rotulo]) => rotulo);
    expect(ordemDaFusao, "a ordem canônica da fusão mudou").toEqual([
      "contato: mutex",
      "contato: linha",
      "conversa: linha",
      "job: repontamento",
    ]);

    const ordemDoDescarte = [
      ["contato: mutex", mutexDoDescarte],
      ["job: linha", jobDoDescarte],
      ["contato: rastro", rastroDoDescarte],
    ]
      .sort((a, b) => (a[1] as number) - (b[1] as number))
      .map(([rotulo]) => rotulo);
    expect(
      ordemDoDescarte,
      "o descarte e a fusão têm de pegar o mutex da ficha ANTES de qualquer linha: " +
        "job antes do mutex é a ordem invertida do 40P01",
    ).toEqual(["contato: mutex", "job: linha", "contato: rastro"]);

    // O rastro (aviso + linha do tempo, que é FK para `contacts`) escreve no
    // MESMO contato que o mutex protege — não no que o claim lembrava.
    const contatoDaEscrita = exigirPosicao(
      DESCARTE,
      /const contato = contatoDoClaim;/,
      "a escrita do rastro no contato do mutex",
    );
    expect(
      contatoDaEscrita,
      "o rastro tem de escrever no contato que o mutex protege (`contatoDoClaim`)",
    ).toBeGreaterThan(jobDoDescarte);
  });

  it("o mutex é pedido ao banco, com organização e contato, antes do job", () => {
    // A chamada bruta: o advisory é `fn_service_lock(organização, contato)` —
    // a MESMA chave que `fn_mesclar_contatos` usa (`p_organization_id`,
    // `v_service_contact`). Um parâmetro trocado aqui pega um mutex que ninguém
    // mais disputa: não serializa nada e a cerca de ordem não veria.
    expect(
      DESCARTE,
      "o mutex tem de ser `fn_service_lock(organização, contato)` — o mesmo par da fusão",
    ).toMatch(/select public\.fn_service_lock\(\$1::uuid,\$2::uuid\)"?,? \[organizacao, contato\]/);

    const corpo = /async function travarAContatoAntesDoJob\([\s\S]*?\n\}/.exec(DESCARTE)?.[0] ?? "";
    expect(corpo, "o mutex não pode ser condicional a nada além de o contato existir").toMatch(
      /if \(!contato\) return;/,
    );
  });

  it("o comentário diz qual é a ordem canônica e por quê", () => {
    // O conserto é pequeno e o motivo é que o mantém: quem ler daqui a um ano
    // tem de encontrar a ordem (contato → conversa → job) e o ciclo AB-BA sem
    // precisar refazer a medição. Sem isto, "otimizar" o mutex para depois do
    // `for update` volta a parecer uma simplificação inocente.
    const docDoMutex = /\/\*\*\n \* O MUTEX DA FICHA VEM ANTES DE QUALQUER LINHA[\s\S]*?\n \*\/\nasync function travarAContatoAntesDoJob/.exec(
      DESCARTE,
    )?.[0];
    expect(docDoMutex, "o mutex precisa do bloco que explica a ordem canônica").toBeTruthy();
    expect(docDoMutex, "o comentário tem de nomear a função que define a ordem").toMatch(
      /fn_mesclar_contatos/,
    );
    expect(docDoMutex, "o comentário tem de dizer a ORDEM, não só citar a função").toMatch(
      /CONTATO \(mutex\) → CONTATO \(linha\) → CONVERSA \(linha\) → JOB/,
    );
    expect(docDoMutex, "e por que ela é essa: o advisory por ficha é quem serializa").toMatch(
      /advisory|serializa/i,
    );
    expect(docDoMutex, "e o ciclo que ela fecha, com o efeito nos dois lados").toMatch(/40P01|AB-BA/);
  });

  it("a ficha absorvida não recebe rastro: divergência de contato não é descarte deste ciclo", () => {
    // O contato vem do CLAIM. Uma fusão que commitou antes do mutex deixa esta
    // transação com o mutex da ficha ABSORVIDA e com o job já apontando para a
    // que ficou. Escrever o rastro aí seria escrever na lápide; e pedir o mutex
    // da outra ficha depois de travar o job inverteria a ordem de novo. A saída
    // é a da #6025: comparar e não escrever.
    expect(
      DESCARTE,
      "o `for update` tem de devolver o `contact_id` para a conferência",
    ).toMatch(/select id, contact_id from job_queue/);
    expect(
      DESCARTE,
      "sem a conferência, o rastro escreve na ficha absorvida (ou o mutex protege outra ficha)",
    ).toMatch(/rows\[0\]\?\.contact_id !== contatoDoClaim/);
    expect(DESCARTE, "a divergência tem de ser registrada, não engolida").toContain(
      "followup_stale_discard_ficha_mesclada",
    );
    // E o ramo da divergência NÃO pode cancelar nem escrever: o job e o lease
    // seguem para o próximo claim.
    const ramo =
      /if \(rows\.length && contatoDoClaim && rows\[0\]\?\.contact_id !== contatoDoClaim\) \{([\s\S]*?)\n    \} else if \(rows\.length\) \{/.exec(
        DESCARTE,
      )?.[1];
    expect(ramo, "o ramo da divergência tem de existir").toBeTruthy();
    expect(ramo, "o ramo da divergência não pode mexer no job").not.toMatch(
      /cancelJob|fn_followup_turno_descartado/,
    );
    expect(ramo, "o ramo da divergência não pode escrever o rastro").not.toMatch(
      /registrarRetornoDescartado/,
    );
  });

  it("controle: o `for update` do descarte continua conferindo o lease inteiro", () => {
    // O mutex é a trava nova; o lease continua sendo a autoridade do job. Um
    // merge que "simplificar" o `where` do `for update` perderia a conferência
    // de dono e o descarte passaria a encerrar job de outro ciclo.
    const corpoDaTrava = /select id, contact_id from job_queue([\s\S]*?)for update/.exec(DESCARTE);
    expect(
      corpoDaTrava,
      "o `for update` do descarte tem de ler a linha do job (id e contact_id) para conferir o lease",
    ).not.toBeNull();
    const trava = corpoDaTrava?.[1] ?? "";
    for (const [marca, porque] of [
      ["organization_id=$1", "a organização"],
      ["id=$2", "o job"],
      ["kind='followup_turn'", "o tipo (não é descarte de outro job)"],
      ["status='running'", "o estado"],
      ["locked_by=$3", "o dono do lease"],
      ["locked_at=$4::timestamptz", "o instante do claim"],
    ] as const) {
      expect(trava, `o \`for update\` perdeu ${porque}: ${marca}`).toContain(marca);
    }
  });
});
