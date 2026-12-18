/**
 * UM AVISO POR EPISÓDIO DE QUEDA — não um por transição (#5895).
 *
 * ─── O defeito, medido numa instalação real ────────────────────────────────
 *
 * A conexão oscilou por 52 minutos e a Central recebeu 18 avisos do MESMO
 * número. Cada transição (`FAILED → WORKING → SCAN_QR_CODE → FAILED`) abria um
 * item novo, porque o episódio era o próprio status: quando o status mudava, o
 * `escalated_status` não batia e a função INSERIA outro item. O `qr_rescan` e o
 * `channel_number_alert` do mesmo tropeço contavam como dois problemas.
 *
 * ─── O que estes casos prendem ─────────────────────────────────────────────
 *
 * - duas idas e voltas ⇒ UM item, atualizado (estado atual + "N quedas desde
 *   HH:MM"), com o `kind` acompanhando o estado — cair por QR depois de cair
 *   por FAILED é o mesmo episódio, não outro problema;
 * - 10 minutos seguidos em `WORKING` FECHAM o episódio; a queda seguinte abre
 *   um item novo (senão o aviso viraria eterno);
 * - `STARTING` no meio do episódio não fecha nada: é boot, não volta;
 * - canal SÃO, sem episódio, não escreve NADA (o comportamento de hoje);
 * - o empurrão do provedor continua sendo a autoridade sobre o número: a
 *   varredura não fecha nem apaga a marca do que ele abriu;
 * - o aviso do número DE PÉ com defeito (restrição, "não recebe") não espera os
 *   10 minutos: ele fecha na primeira medida limpa, que é o contrato dele.
 *
 * O dublê abaixo guarda ESTADO de verdade (a linha de saúde e os itens), porque
 * o que se afirma aqui é o que ficou gravado depois de uma SEQUÊNCIA — um
 * dublê que só conta chamadas não distingue "atualizou o item aberto" de
 * "abriu outro".
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  DETALHE_NAO_RECEBE,
  MINUTOS_DE_PE_QUE_FECHAM_O_EPISODIO,
  sincronizarSaudeDaConexao,
} from "@/lib/channels/health";

/** A janela que fecha o episódio, em segundos — a régua que a issue fixou. */
const JANELA = MINUTOS_DE_PE_QUE_FECHAM_O_EPISODIO * 60;

type Linha = Record<string, unknown>;

let saudeDaLinha: Linha | null = null;
let itens: Linha[] = [];
let escritas: string[] = [];

/** Só as escritas em itens — é o que distingue aviso novo de item atualizado. */
const escritasEmItens = (): string[] => escritas.filter((e) => e.startsWith("agent_inbox_items:"));

function cadeia(tabela: string, op: string, payload?: Linha): Record<string, unknown> {
  const filtros: [string, unknown][] = [];
  const casam = (linha: Linha) => filtros.every(([coluna, valor]) => linha[coluna] === valor);
  escritas.push(`${tabela}:${op}`);

  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "select") return () => proxy;
        if (prop === "eq")
          return (coluna: string, valor: unknown) => {
            filtros.push([coluna, valor]);
            return proxy;
          };
        if (prop === "maybeSingle")
          return async () => ({ data: saudeDaLinha, error: null });
        if (prop === "then")
          return (ok: (v: unknown) => unknown) => {
            if (tabela === "channel_session_health") {
              if (op === "upsert" && payload) saudeDaLinha = { ...(saudeDaLinha ?? {}), ...payload };
              return Promise.resolve(ok({ data: saudeDaLinha, error: null }));
            }
            if (op === "insert" && payload) {
              itens.push({ id: `item-${itens.length + 1}`, status: "open", ...payload });
            }
            if (op === "update" && payload) {
              for (const item of itens.filter(casam)) Object.assign(item, payload);
            }
            return Promise.resolve(ok({ data: itens.filter(casam), error: null }));
          };
        return () => proxy;
      },
    },
  ) as Record<string, unknown>;
  return proxy;
}

const admin = {
  from: (t: string) => ({
    select: () => cadeia(t, "select"),
    insert: (p: unknown) => cadeia(t, "insert", p as Linha),
    update: (p: unknown) => cadeia(t, "update", p as Linha),
    upsert: (p: unknown) => cadeia(t, "upsert", p as Linha),
  }),
} as never;

const sessao = (status: string) => ({ id: "sess-1", organization_id: "org-1", status });
const caido = (status = "FAILED") => ({ reachable: true, status, detail: null });
const dePe = (segundosNoStatus: number) => ({
  reachable: true,
  status: "WORKING",
  detail: null,
  segundosNoStatus,
});

/** Uma chamada do vigia, como a varredura de 5 em 5 minutos faz. */
async function rodada(status: string, saude: Linha, origem: "varredura" | "empurrao" = "varredura") {
  return sincronizarSaudeDaConexao(admin, sessao(status), saude as never, "Vendas", origem);
}

beforeEach(() => {
  saudeDaLinha = null;
  itens = [];
  escritas = [];
});

describe("duas idas e voltas são UM aviso, atualizado", () => {
  it("⭐ 3 quedas em um episódio → 1 item, com o estado atual e a contagem", async () => {
    // Primeira queda: o item nasce como hoje (texto de hoje, sem contagem).
    expect(await rodada("FAILED", caido())).toBe("avisado");
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatchObject({ kind: "channel_number_alert", status: "open" });
    expect(itens[0]?.body).toBe("Nenhuma mensagem entra nem sai por esta conexão até ela voltar.");

    // Voltou, mas ainda dentro dos 10 minutos: o episódio segue aberto e nada
    // novo entra na Central.
    expect(await rodada("WORKING", dePe(JANELA / 5))).toBe("episodio_aberto");
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatchObject({ status: "open" });

    // Segunda queda, agora por QR: ATUALIZA o mesmo item — e o `kind` acompanha,
    // porque a ação que o operador precisa tomar mudou.
    expect(await rodada("SCAN_QR_CODE", caido("SCAN_QR_CODE"))).toBe("avisado");
    expect(itens, "abriu um segundo aviso para o mesmo episódio").toHaveLength(1);
    expect(itens[0]).toMatchObject({ kind: "qr_rescan", status: "open" });
    expect(itens[0]?.body).toMatch(/2 quedas desde \d{2}:\d{2}\./);

    expect(await rodada("WORKING", dePe(JANELA / 3))).toBe("episodio_aberto");
    expect(await rodada("FAILED", caido())).toBe("avisado");

    expect(itens, "o terceiro tropeço virou um terceiro aviso").toHaveLength(1);
    expect(itens[0]?.body).toContain("3 quedas desde");
    // Uma inserção e duas atualizações — nunca uma inserção por transição. As
    // voltas a `WORKING` não escrevem no item: o episódio segue o mesmo.
    expect(escritasEmItens()).toEqual([
      "agent_inbox_items:insert",
      "agent_inbox_items:update",
      "agent_inbox_items:update",
    ]);
  });

  it("o texto de hoje não muda na PRIMEIRA queda — a contagem só aparece quando há o que contar", async () => {
    // A cota da issue: o comportamento fora do episódio (canal são, primeira
    // queda) fica igual. O corpo do primeiro aviso é o mesmo de antes.
    await rodada("FAILED", caido());
    expect(itens[0]?.body).not.toContain("queda");
    expect(itens[0]?.title).toBe('WhatsApp "Vendas" fora do ar (FAILED)');
  });
});

describe("10 minutos seguidos em WORKING fecham o episódio", () => {
  it("⭐ antes dos 10 minutos o item segue aberto; aos 10, ele fecha e a próxima queda é aviso novo", async () => {
    await rodada("FAILED", caido());

    expect(await rodada("WORKING", dePe(JANELA / 2))).toBe("episodio_aberto");
    expect(itens[0]).toMatchObject({ status: "open" });

    expect(await rodada("WORKING", dePe(JANELA))).toBe("resolvido");
    expect(itens[0], "10 minutos contínuos não fecharam o item").toMatchObject({ status: "resolved" });
    // O episódio precisa ser esquecido, senão a queda seguinte cairia no item
    // já resolvido e não avisaria ninguém.
    expect(saudeDaLinha).toMatchObject({
      escalated_status: null,
      episode_started_at: null,
      episode_drops: 0,
    });

    expect(await rodada("FAILED", caido())).toBe("avisado");
    expect(itens).toHaveLength(2);
    expect(itens[1]).toMatchObject({ status: "open", kind: "channel_number_alert" });
  });

  it("STARTING no meio do episódio NÃO fecha — é boot, não volta (#5522)", async () => {
    await rodada("FAILED", caido());

    expect(await rodada("STARTING", { reachable: true, status: "STARTING", detail: null })).toBe(
      "sem_mudanca",
    );
    expect(itens[0]).toMatchObject({ status: "open" });
    expect(escritasEmItens()).toEqual(["agent_inbox_items:insert"]);

    // FAILED → STARTING → SCAN_QR_CODE abre DOIS itens no código de antes; aqui
    // é o mesmo episódio, atualizado.
    expect(await rodada("SCAN_QR_CODE", caido("SCAN_QR_CODE"))).toBe("avisado");
    expect(itens).toHaveLength(1);
  });

  it("o mesmo estado repetido não escreve nada — a Central não pisca", async () => {
    await rodada("FAILED", caido());
    escritas = [];
    expect(await rodada("FAILED", caido())).toBe("ja_avisado");
    expect(escritasEmItens()).toEqual([]);
  });

  it("⭐ item resolvido À MÃO no meio do episódio: a queda seguinte volta a avisar", async () => {
    // O episódio diz "já avisei", mas o item pode ter sido resolvido na Central
    // entre uma queda e outra. Atualizar zero linhas e dar a queda por avisada
    // deixaria a conexão caída em silêncio para sempre.
    await rodada("FAILED", caido());
    if (itens[0]) itens[0].status = "resolved";

    expect(await rodada("WORKING", dePe(JANELA / 5))).toBe("episodio_aberto");
    expect(await rodada("SCAN_QR_CODE", caido("SCAN_QR_CODE"))).toBe("avisado");

    expect(itens).toHaveLength(2);
    expect(itens[1]).toMatchObject({ kind: "qr_rescan", status: "open" });
  });
});

describe("o canal são, sem episódio, não muda de comportamento", () => {
  it("WORKING há horas, sem aviso aberto: ZERO escrita", async () => {
    expect(await rodada("WORKING", dePe(JANELA * 12))).toBe("sem_mudanca");
    expect(escritas.filter((e) => !e.endsWith(":select")), "escreveu com o canal são").toEqual([]);
  });

  it("um soluço de sonda (`reachable:false`) é aviso — e cai no mesmo episódio", async () => {
    // Do lado de quem atende, um provedor que não responde e um canal caído se
    // sentem igual: o aviso existe, com `warn` e outro texto.
    expect(await rodada("FAILED", { reachable: false, status: null, detail: "ECONNREFUSED" })).toBe(
      "avisado",
    );
    expect(itens[0]).toMatchObject({ severity: "warn" });
    expect(itens[0]?.title).toContain("Não foi possível verificar");

    // E quando o provedor volta a responder caído, é o MESMO episódio.
    expect(await rodada("FAILED", caido())).toBe("avisado");
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatchObject({ kind: "channel_number_alert", severity: "critical" });
  });
});

describe("quem é a autoridade para fechar não mudou", () => {
  it("o episódio do provedor não é fechado pela varredura — nem depois de 10 minutos", async () => {
    expect(await rodada("FAILED", caido(), "empurrao")).toBe("avisado");
    expect(saudeDaLinha).toMatchObject({ escalated_status: "PUSH:FAILED", episode_origin: "empurrao" });

    // A conta segue listada; a sonda diz WORKING e o NÚMERO pode continuar
    // suspenso. Fechar aqui era o defeito que a review adversarial pegou.
    expect(await rodada("WORKING", dePe(JANELA * 1.5))).toBe("sem_mudanca");
    expect(itens[0]).toMatchObject({ status: "open" });
    expect(saudeDaLinha?.escalated_status).toBe("PUSH:FAILED");

    // Quem abriu fecha.
    expect(await rodada("WORKING", dePe(JANELA * 1.5), "empurrao")).toBe("resolvido");
    expect(itens[0]).toMatchObject({ status: "resolved" });
  });

  it("o número de pé com defeito fecha na primeira medida limpa, sem esperar os 10 minutos", async () => {
    const restrito = { reachable: true, status: "WORKING", detail: "envio_restrito_463" };
    expect(await rodada("WORKING", restrito)).toBe("avisado");
    expect(itens[0]).toMatchObject({ kind: "channel_number_alert", status: "open" });
    expect(saudeDaLinha?.escalated_status).toBe("ENVIO_RESTRITO_463");

    const inteiro = { reachable: true, status: "WORKING", detail: null };
    expect(await rodada("WORKING", inteiro)).toBe("resolvido");
    expect(itens[0]).toMatchObject({ status: "resolved" });
  });

  it("o aviso de quem NÃO RECEBE também fecha na medida limpa", async () => {
    const naoRecebe = { reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE };
    expect(await rodada("WORKING", naoRecebe)).toBe("avisado");
    expect(await rodada("WORKING", { reachable: true, status: "WORKING", detail: null })).toBe(
      "resolvido",
    );
  });
});
