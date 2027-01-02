/**
 * A PODA DO ARQUIVO DE WEBHOOKS LIMITA A EXCLUSÃO REAL E NÃO ENGOLE A FALHA.
 *
 * ─── O defeito que este arquivo existe para impedir ─────────────────────────
 *
 * O cron (`app/api/v1/cron/webhook-log-retention`) aplica `.limit(lote)` na
 * representação retornada pelo DELETE, mas isso não limitava as linhas que o
 * SQL apagava. O SQL visto em produção continuava removendo todas as linhas
 * vencidas numa transação ampla. O teste garante que o cron seleciona um lote
 * de IDs e os apaga em chamadas de até 100 IDs.
 *
 * ─── Por que estes casos são do RITUAL, não do detalhe ──────────────────────
 *
 * A régua é que o limite se aplique às linhas apagadas, não só à resposta. O
 * dublê registra os IDs de cada DELETE para impedir que a chamada real volte a
 * apagar mais que o lote escolhido.
 *
 * E o canal da falha é medido no HANDLER do cron, que é quem responde. Há
 * aqui uma assimetria que é doutrina, e não conveniência: a falha do arquivo
 * forense NÃO leva a captação junto (perder um lote é trabalho de uma rodada,
 * e a próxima roda em 5 min repete), mas a falha é DITA — `logger.error`, a
 * linha `retention.sweep_run` com `falhou: true`, Sentry e 500. O caminho
 * INVERSO também é medido, porque sem o `.order()` a captação deixava de rodar
 * naquela rodada inteira, o que seria trocar uma tabela quebrada por duas.
 *
 * O que estes casos NÃO medem: o que o Postgres aceita de fato, medido contra
 * um banco real em `tests/invariants/`. Aqui o dublê só carrega a régua.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ErroAoApagarLinhasVelhas,
  podarArquivoDeWebhooks,
} from "@/lib/channels/retencao-do-arquivo";

vi.mock("@/lib/env", () => ({
  env: {
    INTERNAL_CRON_SECRET: "segredo",
    INTERNAL_SECRET: "",
    WEBHOOK_LOG_BODY_RETENTION_DAYS: 7,
    WEBHOOK_LOG_ROW_RETENTION_DAYS: 90,
    LEAD_CAPTURE_RETENTION_DAYS: "",
  },
}));

const auditou = vi.fn();
vi.mock("@/lib/audit", () => ({ audit: (...args: unknown[]) => auditou(...args) }));
const capturou = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => capturou(...args),
}));

/** O que o DELETE do arquivo forense devolve nesta rodada. */
let respostaDeleteArquivo: { data: { id: string }[]; error: { message: string } | null };
/** O que a busca do arquivo forense enxerga (passo 1, o esvaziamento). */
let linhasDoArquivo: { id: string; received_at: string }[] = [];
/** O que o DELETE da captação devolve — a poda IRMÃ, que roda no mesmo tique. */
let respostaDeleteCaptacao: { data: { id: string }[]; error: { message: string } | null };
/** A poda das marcas dos efeitos (#6301): apaga nada e não falha, salvo quando o caso pede. */
let respostaDeleteMarcas: { data: { message_id: string }[]; error: { message: string } | null } = {
  data: [],
  error: null,
};
/** A ordem que cada poda mandou ao banco, e com que lote. `apagando` diz de que cadeia veio. */
let ordensPedidas: { tabela: string; coluna: string; lote: number; apagando: boolean }[] = [];
let idsApagadosPorChamada: { tabela: string; ids: string[] }[] = [];

/**
 * O dublê de banco das DUAS tabelas, e o coração do arquivo: `limit` sem
 * `order` LANÇA, como o PostgREST 12.2 faz (400 PGRST109). Uma exceção vinda
 * de dentro do `limit` é o que separa "o banco recusou" de "a poda rodou": com
 * ela, o `catch` da função nem é alcançado, e é por isso que tirar o
 * `.order()` reprova os casos de SUCESSO também, e não só os de falha.
 *
 * A superfície é de UM `from` só, e as duas tabelas se distinguem pelo NOME
 * (que é o que a função pede) e pela RESPOSTA que a Promise entrega. Isso é
 * proposital: um dublê com um objeto por tabela teria que adivinhar, para cada
 * chamada, se o chamador está no meio da busca ou no fim do DELETE — e adivinhar
 * errado faz o defeito aparecer como erro de dublê, que é o modo mais caro de
 * não guardar nada. Aqui a distinção é o dado, não o objeto.
 */
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const arquivo = tabela === "webhook_events_log";
      // O que a CADEIA de chamadas devolve. A do DELETE é a resposta de um
      // `then` — a própria cadeia é um `thenable` — e a da busca idem; a
      // diferença é que a cadeia que passou por `delete` devolve a resposta de
      // apagar, e a que não passou devolve as linhas do arquivo.
      // A poda das marcas dos efeitos (#6301) roda no mesmo tique e não é o que
      // este arquivo mede: apaga nada e não falha.
      const marcas = tabela === "efeitos_da_entrada";
      const respostaDelete = () =>
        marcas ? respostaDeleteMarcas : arquivo ? respostaDeleteArquivo : respostaDeleteCaptacao;
      let idsDaChamada: string[] = [];
      let camposSelecionados = "";
      let atualizando = false;
      const respostaBusca = () =>
        arquivo && camposSelecionados === "id"
          ? {
              data: respostaDeleteArquivo.error
                ? [{ id: "id-de-teste-com-erro" }]
                : respostaDeleteArquivo.data,
              error: null,
            }
          : { data: linhasDoArquivo, error: null };

      // A superfície do DELETE: `.delete().lt().select().order().limit()`.
      let ordenado = false;
      // A ordem e o lote que ESTA chamada recebeu, já pareados — o `limit`
      // chega depois do `order`, então o par só se fecha aqui.
      const registro: { coluna: string; lote: number } = { coluna: "", lote: 0 };
      // A CADEIA, e o que ela sabe sobre si mesma: se um `delete` já passou por
      // ela, o `then` no fim devolve a resposta de apagar. A FLAG é local (por
      // closure) e não uma propriedade do objeto, para que o dublê não finja
      // ter um campo `apagando` que o `supabase-js` não tem.
      let apagando = false;
      const cadeia: Record<string, unknown> = {
        delete: () => {
          apagando = true;
          return cadeia;
        },
        lt: () => cadeia,
        lte: () => cadeia,
        is: () => cadeia,
        in: (_coluna: string, ids: string[]) => {
          idsDaChamada = ids;
          if (apagando) idsApagadosPorChamada.push({ tabela, ids });
          return cadeia;
        },
        update: () => {
          atualizando = true;
          return cadeia;
        },
        select: (campos: string) => {
          camposSelecionados = campos;
          return cadeia;
        },
        order: (coluna: string) => {
          ordenado = true;
          // A coluna e a direção: `id` ascendente, a mesma da poda irmã e da
          // décima poda. `received_at` pareceria mais "natural" e trocaria a
          // ordem estável por uma que muda quando entra linha nova.
          registro.coluna = coluna;
          // O `apagando` viaja JUNTO porque esta cadeia faz as duas coisas: a
          // busca do passo 1 também tem `order` (por `received_at`, e isso é
          // dela, não é o defeito), e é o `order` da cadeia APAGADA que a issue
          // mede. Sem marcar, o caso veria as duas e não saberia qual é qual.
          ordensPedidas.push({ tabela, ...registro, apagando });
          return cadeia;
        },
        limit: (n: number) => {
          if (!ordenado) {
            throw new Error("PGRST109: A 'limit' was applied without an explicit 'order'");
          }
          // O registro desta chamada é o ÚLTIMO `order` desta tabela, e o
          // `limit` só chega depois dele — daí percorrer de trás para frente.
          for (let i = ordensPedidas.length - 1; i >= 0; i -= 1) {
            const o = ordensPedidas[i];
            if (o && o.tabela === tabela) {
              o.lote = n;
              break;
            }
          }
          return cadeia;
        },
        then: (r: (v: unknown) => unknown) => {
          const resposta = apagando
            ? arquivo && idsDaChamada.length > 0
              ? {
                  data: respostaDeleteArquivo.data.filter((row) => idsDaChamada.includes(row.id)),
                  error: respostaDeleteArquivo.error,
                }
              : respostaDelete()
            : atualizando
              ? { data: linhasDoArquivo, error: null }
              : respostaBusca();
          return Promise.resolve(resposta).then(r);
        },
      };
      return cadeia;
    },
  }),
}));

/**
 * Prepara a rodada: escolhe o que cada DELETE devolve e zera o que se mede.
 * Devolve o MESMO cliente que o módulo recebe — o dublê mora no mock acima, e
 * duplicá-lo aqui seria ter dois bancos com a mesma memória.
 */
async function banco(sobrescreve?: {
  arquivo?: Partial<typeof respostaDeleteArquivo>;
  captacao?: Partial<typeof respostaDeleteCaptacao>;
}) {
  respostaDeleteArquivo = { data: [], error: null, ...sobrescreve?.arquivo };
  respostaDeleteCaptacao = { data: [], error: null, ...sobrescreve?.captacao };
  respostaDeleteMarcas = { data: [], error: null };
  linhasDoArquivo = [];
  ordensPedidas = [];
  idsApagadosPorChamada = [];
  const { createAdminClient } = await import("@/lib/supabase/admin");
  return createAdminClient() as never;
}

describe("o DELETE do arquivo de webhooks respeita o tamanho real do lote", () => {
  it("seleciona no máximo o lote e divide os UUIDs em chamadas menores", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => ({ id: `evento-${i}` }));
    const admin = await banco({ arquivo: { data: ids } });
    const r = await podarArquivoDeWebhooks(admin, {
      diasComCorpo: 7,
      diasParaApagar: 90,
      lote: 250,
    });

    expect(r.apagadas).toBe(250);
    expect(r.temMais).toBe(true);
    expect(ordensPedidas.find((o) => o.coluna === "id" && !o.apagando)).toEqual({
      tabela: "webhook_events_log",
      coluna: "id",
      lote: 250,
      apagando: false,
    });
    expect(idsApagadosPorChamada.map((chamada) => chamada.ids.length)).toEqual([100, 100, 50]);
    expect(idsApagadosPorChamada.flatMap((chamada) => chamada.ids)).toEqual(
      ids.map((row) => row.id),
    );
  });

  it("não envia DELETE sem IDs e a busca vazia encerra a poda", async () => {
    const admin = await banco();
    const r = await podarArquivoDeWebhooks(admin, { diasComCorpo: 7, diasParaApagar: 90 });
    expect(r.apagadas).toBe(0);
    expect(r.temMais).toBe(false);
    expect(idsApagadosPorChamada).toEqual([]);
  });
});

describe("a falha do DELETE sobe — ela não vira `apagadas: 0`", () => {
  it("propaga a mensagem do banco, com o nome da tabela na frente", async () => {
    // O `warn` que vivia aqui devolvia zero e seguia: na resposta do cron, "o
    // banco recusou" e "não havia nada vencido" eram a mesma linha. A mensagem
    // precisa chegar ao operador com o NOME da tabela — `webhook_events_log` —
    // e não com o texto cru do Postgres, que sozinho não diz qual das duas
    // tabelas da rodada falhou.
    const admin = await banco({
      arquivo: { error: { message: "permission denied for table webhook_events_log" } },
    });
    await expect(
      podarArquivoDeWebhooks(admin, { diasComCorpo: 7, diasParaApagar: 90 }),
    ).rejects.toThrow(/webhook_events_log: permission denied/);
  });

  it("NÃO devolve um resultado de sucesso — o chamador não pode ler `apagadas: 0`", async () => {
    // A direção que segura a porta de vacuidade: um `catch` que devolvesse
    // `{ apagadas: 0 }` satisfaria qualquer asserção de "não lança" e manteria
    // o defeito inteiro. Aqui a promessa é REJEITA.
    const admin = await banco({ arquivo: { error: { message: "connection reset by peer" } } });
    await expect(
      podarArquivoDeWebhooks(admin, { diasComCorpo: 7, diasParaApagar: 90 }),
    ).rejects.toBeInstanceOf(Error);
  });

  it("carrega o que o passo 1 JÁ esvaziou — a rodada não perde o trabalho feito", async () => {
    // A parte que o molde da irmã não tinha, porque a irmã tem só um passo.
    // Aqui são DOIS: esvaziar o corpo e depois apagar a linha. O DELETE
    // recusado acontece DEPOIS do esvaziamento, então uma rodada que esvaziou
    // 500 linhas e falhou ao apagar não é a mesma que uma que não fez nada.
    // Perder o `esvaziadas: 500` faria a rodada falhar parecendo ociosidade —
    // que é o que aissue descreve, um degrau abaixo.
    const admin = await banco({
      arquivo: { error: { message: "permission denied" } },
    });
    linhasDoArquivo = Array.from({ length: 3 }, (_, i) => ({
      id: `e${i}`,
      received_at: `2026-01-0${i + 1}T10:00:00.000Z`,
    }));
    const erro = await podarArquivoDeWebhooks(admin, {
      diasComCorpo: 7,
      diasParaApagar: 90,
      lote: 3,
    }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ErroAoApagarLinhasVelhas);
    const parcial = (erro as InstanceType<typeof ErroAoApagarLinhasVelhas>).parcial;
    expect(parcial.esvaziadas).toBe(3);
    expect(parcial.apagadas).toBe(0);
  });

  it("a falha da BUSCA continua devolvendo zero — só o DELETE é irreversível", async () => {
    // A direção que segura a porta do OUTRO lado, e ela é doutrina, não
    // esquecimento: a busca é idempotente e o mesmo lote volta a ser escolhido
    // na rodada seguinte de 5 em 5 minutos, enquanto o DELETE é a linha que
    // some para sempre. Transformar o `catch` da busca em `throw` derrubaria o
    // 200 por um lote que se refaz sozinho — e o conserto da issue é sobre o
    // DELETE, não sobre a busca. Este caso existe para travar a linha do meio:
    // um refactor "já que a falha sobe, então tudo sobe" voltaria a derrubar
    // a rodada por um motivo que não se repete.
    const admin = {
      from: () => ({
        select: () => ({
          is: () => ({
            lt: () => ({
              order: () => ({
                limit: () => Promise.resolve({ data: null, error: { message: "timeout" } }),
              }),
            }),
          }),
        }),
      }),
    } as never;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      podarArquivoDeWebhooks(admin, { diasComCorpo: 7, diasParaApagar: 90 }),
    ).resolves.toMatchObject({ esvaziadas: 0, apagadas: 0, temMais: false });
    aviso.mockRestore();
  });
});

describe("o handler do cron — a falha do arquivo sai pelo mesmo canal das irmãs", () => {
  beforeEach(() => {
    auditou.mockClear();
    capturou.mockClear();
  });

  /** O handler com o cron autorizado, montando a `url` que ele também lê. */
  async function chamarCron(): Promise<Response> {
    const { GET } = await import("@/app/api/v1/cron/webhook-log-retention/route");
    // A `url` é LIDA pelo handler (o ajuste de `?lote=`), então um objeto de
    // cabeçalhos só não basta — é o mesmo formato que o `cron-auth` mede
    // (`tests/unit/cron-auth.test.ts`).
    return GET({
      url: "http://localhost/api/v1/cron/webhook-log-retention",
      headers: new Headers({ authorization: "Bearer segredo" }),
    } as never);
  }

  it("rodada em dia responde 200 e a poda do arquivo apagou o que veio", async () => {
    await banco({ arquivo: { data: [{ id: "e1" }, { id: "e2" }] } });
    const resposta = await chamarCron();
    expect(resposta.status).toBe(200);
    const corpo = (await resposta.json()) as {
      data: { apagadas: number; captacao: { apagadas: number } };
    };
    expect(corpo.data.apagadas).toBe(2);
    expect(auditou).not.toHaveBeenCalled();
  });

  it("banco recusa o DELETE do arquivo: a linha `falhou` ENTRA na trilha", async () => {
    // O laço de retorno, o mesmo das irmãs: sem esta linha, uma poda que
    // parou de funcionar num clone é indistinguível, na trilha, de um dia sem
    // nada vencido. E a linha tem de dizer QUAL poda falhou — `metadata.poda` é
    // o que separa esta falha da falha da captação na mesma rodada.
    await banco({
      arquivo: { error: { message: "permission denied for table webhook_events_log" } },
    });
    await chamarCron();
    expect(auditou).toHaveBeenCalledTimes(1);
    expect(auditou.mock.calls[0]?.[0]).toMatchObject({
      action: "retention.sweep_run",
      metadata: { falhou: true, poda: "webhook_events_log" },
    });
  });

  it("banco recusa o DELETE do arquivo: a rodada responde 500", async () => {
    // O `curl -fsS` do scheduler (`docker/scheduler/entrypoint.sh`) é quem
    // dispara este tique; um 200 de "tudo certo" depois de uma falha seria o
    // defeito que a issue descreve, só que com mais um degrau.
    await banco({ arquivo: { error: { message: "connection reset by peer" } } });
    const resposta = await chamarCron();
    expect(resposta.status).toBe(500);
    const corpo = (await resposta.json()) as { error: { code: string } };
    expect(corpo.error.code).toBe("internal_error");
  });

  it("banco recusa o DELETE do arquivo: o Sentry é chamado", async () => {
    // Terceiro canal, e o único que sobrevive a um contêiner cujo stdout
    // ninguém lê. A chamada é por import DINÂMICO — por isso o `await` de um
    // tique de event loop depois do handler: a promise do `import` é resolvida
    // DEPOIS de a resposta ser devolvida (é o que a deixa `void`, como em
    // `reportAuditFailure`), e um teste que afirmasse no mesmo tique mediria a
    // ordem das microtasks, não o canal.
    await banco({ arquivo: { error: { message: "connection reset by peer" } } });
    await chamarCron();
    await new Promise((r) => setTimeout(r, 0));
    expect(capturou).toHaveBeenCalledTimes(1);
    expect((capturou.mock.calls[0]?.[0] as Error).message).toMatch(/webhook_events_log/);
  });

  it("o que o passo 1 esvaziou ANTES da falha vem no corpo do 500", async () => {
    // A parte que só existe porque a poda tem DOIS passos. O relatório do
    // trabalho feito não pode ser engolido pela exceção que veio depois dele:
    // sem isto, uma rodada que esvaziou 3 linhas e falhou ao apagar reportaria
    // `esvaziadas: 0` ao operador, que é a mentira que a issue descreve com
    // outro nome.
    await banco({ arquivo: { error: { message: "permission denied" } } });
    linhasDoArquivo = [
      { id: "e1", received_at: "2026-01-01T10:00:00.000Z" },
      { id: "e2", received_at: "2026-01-02T10:00:00.000Z" },
    ];
    const resposta = await chamarCron();
    expect(resposta.status).toBe(500);
    const corpo = (await resposta.json()) as {
      error: { details: { arquivo_forense: { esvaziadas: number; apagadas: number } } };
    };
    expect(corpo.error.details.arquivo_forense).toMatchObject({ esvaziadas: 2, apagadas: 0 });
  });

  it("a falha do arquivo NÃO leva a captação junto — ela roda no mesmo tique", async () => {
    // A assimetria, que é doutrina e não conveniência. Perder um lote de
    // esvaziamento é trabalho de UMA rodada, e a próxima roda em 5 minutos
    // repete o mesmo lote; a captação é um horizonte longo e não pode ser
    // aguada por causa de uma tabela vizinha. O inverso — a falha da captação
    // derrubando o relatório do arquivo — já é medido no arquivo da irmã.
    await banco({
      arquivo: { error: { message: "permission denied for table webhook_events_log" } },
      captacao: { data: [{ id: "c1" }, { id: "c2" }] },
    });
    const resposta = await chamarCron();
    expect(resposta.status).toBe(500);
    const corpo = (await resposta.json()) as {
      error: {
        details: {
          arquivo_forense: { esvaziadas: number };
          captacao: { apagadas: number };
        };
      };
    };
    expect(corpo.error.details.captacao.apagadas).toBe(2);
  });

  it("a poda das marcas dos efeitos (#6301): apaga e conta; a falha dela é dita e não derruba a rodada", async () => {
    await banco();
    respostaDeleteMarcas = { data: [{ message_id: "m1" }, { message_id: "m2" }], error: null };
    const certa = await chamarCron();
    expect(certa.status).toBe(200);
    expect((await certa.json()).data).toMatchObject({ marcas_dos_efeitos_apagadas: 2 });
    expect(auditou).not.toHaveBeenCalled();

    await banco();
    respostaDeleteMarcas = {
      data: [],
      error: { message: "permission denied for table efeitos_da_entrada" },
    };
    const resposta = await chamarCron();
    expect(resposta.status).toBe(200);
    expect(auditou).toHaveBeenCalledTimes(1);
    expect((auditou.mock.calls[0]![0] as { metadata: { poda: string } }).metadata.poda).toBe(
      "efeitos_da_entrada",
    );
  });

  it("as DUAS falhas na mesma rodada: DUAS linhas na trilha, cada uma dizendo qual poda", async () => {
    // A linha que a duplicação do reporte teria quebrado. Sem `poda` no
    // metadata (ou com a mesma `poda` nas duas), o operador veria duas linhas
    // `falhou` idênticas na mesma rodada e não saberia se uma tabela ou duas
    // pararam — que é a pergunta que o `?lote=` do primeiro dia torna urgente.
    await banco({
      arquivo: { error: { message: "permission denied for table webhook_events_log" } },
      captacao: { error: { message: "permission denied for table webhook_lead_captures" } },
    });
    const resposta = await chamarCron();
    expect(resposta.status).toBe(500);
    expect(auditou).toHaveBeenCalledTimes(2);
    const podas = auditou.mock.calls.map(
      (c) => (c[0] as { metadata: { poda: string } }).metadata.poda,
    );
    expect(podas.sort()).toEqual(["webhook_events_log", "webhook_lead_captures"]);
  });
});
