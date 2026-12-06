/**
 * A VARREDURA DE SAÚDE DÁ A VEZ A TODAS AS SESSÕES — não às mesmas 50 para sempre.
 *
 * ─── O defeito, medido (#5722) ──────────────────────────────────────────────
 *
 * `app/api/v1/cron/channel-health/route.ts` lia `.is("archived_at", null)` com
 * `.limit(50)` e NENHUMA ordenação: o Postgres devolve o mesmo lote em toda
 * rodada, e nada tira a linha saudável da cabeça da fila (a única escrita era
 * `consecutive_health_fails`, `status` e `status_reason`). Numa instalação de
 * verdade, a sessão oficial de OUTRA organização ficou com o transporte em
 * `FAILED` e a coluna em `WORKING` por três rodadas seguidas — o vigia não pode
 * avisar de uma queda que nunca observou.
 *
 * O defeito tem duas metades, e as duas aparecem aqui:
 *
 *   1. SEM FILA: 51 linhas elegíveis e teto de 50 → a 51ª nunca é sondada, roda
 *      após rodada. A correção é a vez por ANTIGUIDADE DE SONDA
 *      (`health_probe_at`, a coluna própria da fila): quem foi sondado há mais
 *      tempo vem primeiro, a linha carimbada sai da cabeça, e a 51ª entra na
 *      rodada seguinte — inclusive depois de reiniciar o agendador, porque a
 *      fila mora nas LINHAS, não na memória do processo.
 *   2. FILTRO DEPOIS DO TETO: voz (`canalConhecidoSemMensagem`) e sessão de
 *      teste (`ehNomeDeSessaoE2E`) eram descartadas DENTRO do laço, depois do
 *      `limit`. Cinquenta linhas de seed enchiam os 50 lugares e a instalação
 *      inteira ficava sem sonda. A correção lê em PÁGINAS e só para quando tem
 *      50 linhas SONDÁVEIS: categoria não consome lugar.
 *   3. CARIMBO ERRADO: a fila não pode morar em `last_health_check_at`. Essa
 *      coluna significa "última verificação BEM-SUCEDIDA" — a tela de Conexões
 *      mostra a idade dela e a ferramenta MCP `crm_get_channel_status` a
 *      entrega aos agentes. Carimbá-la ANTES da pergunta faz um transporte
 *      fora do ar aparecer como "Verificado há 2 min"; carimbá-la só no sucesso
 *      faz a sessão que nunca responde parar na cabeça da fila e monopolizar as
 *      50 vagas. A vez é da TENTATIVA (inclusive a que lança, a que volta
 *      `reachable:false` e a que sai pelo `continue`), e `last_health_check_at`
 *      só é gravada com `reachable:true`.
 *   4. UMA ORGANIZAÇÃO TOMA TODAS AS VAGAS: com 50 sessões mudas da organização
 *      A na frente da fila, a oficial da B esperava a vez seguinte — e se as
 *      mudas se recarimbassem, esperava para sempre. Nenhuma organização leva o
 *      lote inteiro quando há outra com sessão elegível na janela: a fatia de
 *      cada uma é no máximo `LIMITE - (organizações - 1)`, então a B entra já na
 *      primeira rodada.
 *
 * ─── Por que este teste EXECUTA a rota ──────────────────────────────────────
 *
 * O banco é de mentira, mas obedece ao contrato que importa: projeta as colunas
 * do `select`, aplica `is`/`eq`/`order`/`range`/`limit`, e GRAVA o `update` de
 * volta na linha — é o que faz a segunda rodada significar o que ela significa
 * em produção. Ler o fonte (procurar `.order(`) passaria verde com a ordenação
 * na coluna errada, ou com o carimbo depois da sonda; os casos abaixo medem o
 * que o transporte RECEBEU em cada rodada.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NOMES_DE_SESSAO_E2E } from "@/lib/channels/sessoes-e2e";

type Linha = Record<string, unknown>;

const SEGREDO = "segredo-do-vigia-da-varredura";

const duble = vi.hoisted(() => {
  type Linha = Record<string, unknown>;

  const estado = {
    linhas: [] as Linha[],
    sondadas: [] as string[],
    /** Session refs cujo transporte não responde (`reachable:false`) — o canal caído. */
    semResposta: new Set<string>(),
    ops: [] as { tabela: string; op: string; payload?: unknown }[],
  };

  /** O `select` É aplicado: coluna que sumir da consulta some da linha lida. */
  function projetar(colunas: string, linhas: Linha[]): Linha[] {
    const chaves = colunas
      .split(",")
      .map((c) => c.trim())
      .filter((c) => c && c !== "*");
    return linhas.map((l) => Object.fromEntries(chaves.map((k) => [k, l[k]])));
  }

  const ordenacao = (col: string, asc: boolean, nullsFirst: boolean) => (a: Linha, b: Linha) => {
    const av = a[col] ?? null;
    const bv = b[col] ?? null;
    if (av === null || bv === null) {
      if (av === null && bv === null) return 0;
      const vazioPrimeiro = av === null ? -1 : 1;
      return nullsFirst ? vazioPrimeiro : -vazioPrimeiro;
    }
    const r = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
    return asc ? r : -r;
  };

  function criarCadeia(tabela: string) {
    let colunas = "*";
    const filtros: Array<(l: Linha) => boolean> = [];
    const ordens: Array<{ col: string; asc: boolean; nullsFirst: boolean }> = [];
    let de = 0;
    let ate: number | null = null;
    let patch: Linha | null = null;

    const cadeia = {
      select(c?: string) {
        if (c) colunas = c;
        return cadeia;
      },
      is(col: string, valor: unknown) {
        filtros.push((l) => (l[col] ?? null) === valor);
        return cadeia;
      },
      eq(col: string, valor: unknown) {
        filtros.push((l) => l[col] === valor);
        return cadeia;
      },
      in(col: string, valores: readonly unknown[]) {
        filtros.push((l) => valores.includes(l[col]));
        return cadeia;
      },
      not(col: string, _op: string, valores: readonly unknown[]) {
        filtros.push((l) => !valores.includes(l[col]));
        return cadeia;
      },
      order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
        ordens.push({
          col,
          asc: opts?.ascending !== false,
          nullsFirst: opts?.nullsFirst === true,
        });
        return cadeia;
      },
      range(deLinha: number, ateLinha: number) {
        de = deLinha;
        ate = ateLinha;
        return cadeia;
      },
      limit(n: number) {
        de = 0;
        ate = n - 1;
        return cadeia;
      },
      update(payload: Linha) {
        patch = payload;
        return cadeia;
      },
      insert(payload: unknown) {
        estado.ops.push({ tabela, op: "insert", payload });
        return cadeia;
      },
      upsert(payload: unknown) {
        estado.ops.push({ tabela, op: "upsert", payload });
        return cadeia;
      },
      maybeSingle: async () => ({
        data: tabela === "organizations" ? { locale: "pt-BR" } : null,
        error: null,
      }),
      then<T>(
        cumprido?: (v: { data: unknown; error: null }) => T | PromiseLike<T>,
        recusado?: (m: unknown) => T | PromiseLike<T>,
      ): Promise<T> {
        const alvos = estado.linhas.filter((l) => filtros.every((f) => f(l)));

        if (patch) {
          // O `update` GRAVA nas linhas de verdade: o carimbo da vez tem de
          // sobreviver até a rodada seguinte, senão a fila nunca anda.
          for (const l of alvos) Object.assign(l, patch);
          return Promise.resolve({ data: null, error: null }).then(cumprido, recusado);
        }

        let lidas = [...alvos];
        for (let i = ordens.length - 1; i >= 0; i--) {
          const ordem = ordens[i];
          if (!ordem) continue;
          lidas = lidas.sort(ordenacao(ordem.col, ordem.asc, ordem.nullsFirst));
        }
        lidas = lidas.slice(de, ate === null ? undefined : ate + 1);

        const dados = tabela === "channel_sessions" ? projetar(colunas, lidas) : [];
        return Promise.resolve({ data: dados, error: null }).then(cumprido, recusado);
      },
    };

    return cadeia;
  }

  const admin = { from: (tabela: string) => criarCadeia(tabela) };

  return { estado, admin };
});

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: SEGREDO, INTERNAL_SECRET: "segredo-interno" },
}));

vi.mock("@/lib/logger", () => ({ logger: { error: () => undefined, warn: () => undefined } }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => duble.admin }));

// O seam inteiro, dublado — menos o que está sob medida: `getAdapter` registra a
// sonda e responde por organização, e `resolveSessionRef`/`canalConhecidoSemMensagem`
// continuam os de verdade (a categoria é justamente o que não pode ocupar lugar).
vi.mock("@/lib/channels", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();

  return {
    ...original,
    getAdapter: (provider: string) => {
      if (provider === "provider-do-futuro") {
        throw new Error("unknown_channel_provider: provider-do-futuro");
      }
      return {
        checkHealth: async ({ sessionRef }: { organizationId: string; sessionRef: string }) => {
          duble.estado.sondadas.push(sessionRef);
          // A sessão muda: o transporte não respondeu. É a conexão que o
          // anti-pisco precisa perguntar de novo na rodada seguinte — e que não
          // pode ser carimbada como "verificada".
          if (duble.estado.semResposta.has(sessionRef)) {
            return { reachable: false, status: null, detail: "transport_timeout" };
          }
          // A realidade do defeito: o transporte da organização B responde
          // FAILED enquanto a coluna dela segue dizendo WORKING.
          const status = sessionRef.startsWith("oficial-") ? "FAILED" : "WORKING";
          return { reachable: true, status, detail: null };
        },
      };
    },
  };
});

// O aviso não é o que este arquivo mede: a sincronização de saúde é dublada para
// devolver "nada mudou", e a rodada inteira fica observável pelas sondas.
vi.mock("@/lib/channels/health", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sincronizarSaudeDaConexao: async () => "sem_mudanca",
}));

function sessaoWaha(id: string, org: string): Linha {
  return {
    id,
    organization_id: org,
    status: "WORKING",
    display_name: id,
    phone_number: null,
    archived_at: null,
    last_health_check_at: null,
    /** A vez na fila da varredura: `null` = nunca sondada (a cabeça). */
    health_probe_at: null,
    provider: "waha",
    waha_session_name: `org_${org}_${id}`,
    meta_phone_number_id: null,
    zernio_account_id: null,
    datafy_phone_number_id: null,
    telegram_bot_id: null,
    webchat_public_key: null,
  };
}

/** A sessão oficial da organização B — a que o defeito nunca sondava. */
const OFICIAL_DA_B: Linha = {
  id: "oficial-b",
  organization_id: "org-b",
  status: "WORKING",
  display_name: "Oficial da B",
  phone_number: null,
  archived_at: null,
  last_health_check_at: null,
  /** A vez na fila da varredura: `null` = nunca sondada (a cabeça). */
  health_probe_at: null,
  provider: "meta_cloud",
  waha_session_name: null,
  meta_phone_number_id: "oficial-phone-id-da-b",
  zernio_account_id: null,
  datafy_phone_number_id: null,
  telegram_bot_id: null,
  webchat_public_key: null,
};

function requisicao(): NextRequest {
  return new NextRequest("http://localhost/api/v1/cron/channel-health", {
    headers: { authorization: `Bearer ${SEGREDO}` },
  });
}

async function rodar(): Promise<{ sessoes: number; verificadas: number; ignoradas: number }> {
  const { GET } = await import("@/app/api/v1/cron/channel-health/route");
  const res = await GET(requisicao());
  const json = (await res.json()) as { data?: Record<string, number> };
  return (json.data ?? {}) as { sessoes: number; verificadas: number; ignoradas: number };
}

beforeEach(() => {
  duble.estado.linhas = [];
  duble.estado.sondadas = [];
  duble.estado.semResposta = new Set();
  duble.estado.ops = [];
});

describe("a varredura de saúde dá a vez a todas as sessões", () => {
  it("51 sessões elegíveis: duas rodadas de 50 cobrem as 51 — a oficial da outra organização inclusive", async () => {
    duble.estado.linhas = [
      ...Array.from({ length: 50 }, (_, i) => sessaoWaha(`a-${String(i + 1).padStart(2, "0")}`, "org-a")),
      OFICIAL_DA_B,
    ];

    const primeira = await rodar();
    const sondadasNaPrimeira = [...duble.estado.sondadas];

    expect(primeira.verificadas, "a primeira rodada sonda o teto de 50").toBe(50);
    expect(
      sondadasNaPrimeira,
      "o teto por rodada continua sendo 50: é orçamento de rede, não defeito",
    ).toHaveLength(50);
    expect(
      sondadasNaPrimeira,
      "com 50 lugares e 51 linhas, um lugar é da organização B: nenhuma organização leva o lote inteiro",
    ).toContain("oficial-phone-id-da-b");
    expect(
      sondadasNaPrimeira,
      "e o lugar da B sai de uma linha da A, não do teto: a rodada continua com 50 sondas",
    ).toHaveLength(50);

    const segunda = await rodar();
    const sondadasNaSegunda = duble.estado.sondadas.slice(50);

    expect(
      sondadasNaSegunda,
      "a rodada seguinte sonda a linha que ficou de fora (a fila anda pelo carimbo da vez)",
    ).toContain("org_org-a_a-50");
    expect(sondadasNaSegunda, "e continua gastando o teto de 50").toHaveLength(50);

    const distintas = new Set(duble.estado.sondadas);
    expect(
      distintas.size,
      `duas rodadas têm de cobrir as 51 sessões elegíveis; cobriram ${distintas.size}`,
    ).toBe(51);
  });

  it("sessão muda não é carimbada como VERIFICADA — só a tentativa é que anda na fila", async () => {
    duble.estado.linhas = [
      sessaoWaha("a-muda", "org-a"),
      sessaoWaha("b-viva", "org-b"),
    ];
    duble.estado.semResposta = new Set(["org_org-a_a-muda"]);

    const rodada = await rodar();

    expect(rodada.verificadas, "as duas foram perguntadas").toBe(2);
    expect(
      duble.estado.linhas.find((l) => l.id === "a-muda")?.health_probe_at,
      "a sessão muda tem de sair da cabeça da fila: a vez é da TENTATIVA",
    ).not.toBeNull();
    expect(
      duble.estado.linhas.find((l) => l.id === "a-muda")?.last_health_check_at,
      "transporte que não respondeu NÃO pode aparecer como \"Verificado agora\": " +
        "last_health_check_at é a última verificação bem-sucedida, e a tela de Conexões mostra a idade dela",
    ).toBeNull();
    expect(
      duble.estado.linhas.find((l) => l.id === "b-viva")?.last_health_check_at,
      "a que respondeu é carimbada como verificada",
    ).not.toBeNull();
  });

  it("50 sessões mudas de uma organização não tomam todas as vagas — a outra organização é sondada já na primeira rodada", async () => {
    const mudas = Array.from({ length: 50 }, (_, i) => sessaoWaha(`a-muda-${String(i + 1).padStart(2, "0")}`, "org-a"));
    duble.estado.linhas = [...mudas, OFICIAL_DA_B];
    duble.estado.semResposta = new Set(mudas.map((l) => `org_org-a_${String(l.id)}`));

    const primeira = await rodar();

    expect(
      duble.estado.sondadas,
      "com 50 mudas da A na frente da fila, a oficial da B fica sem sonda: uma organização não pode " +
        "ocupar as 50 vagas quando outra tem sessão elegível",
    ).toContain("oficial-phone-id-da-b");
    expect(duble.estado.sondadas.length, "e o teto de 50 continua de pé").toBeLessThanOrEqual(50);

    const segunda = await rodar();
    const distintas = new Set(duble.estado.sondadas);

    expect(
      distintas.size,
      `as 51 sessões têm de ser sondadas em duas rodadas; foram ${distintas.size}`,
    ).toBe(51);
    expect(
      duble.estado.linhas.filter((l) => l.organization_id === "org-a").every((l) => l.last_health_check_at === null),
      "nenhuma muda foi carimbada como verificada, em rodada nenhuma",
    ).toBe(true);
  });

  it("voz e sessão de teste não consomem os 50 lugares — e a página seguinte é lida", async () => {
    duble.estado.linhas = [
      // 120 linhas de categoria, com id que as põe na FRENTE da ordenação: é a
      // instalação que o `limit(50)` cegava por inteiro.
      ...Array.from({ length: 120 }, (_, i) => ({
        ...sessaoWaha(`a-voz-${String(i + 1).padStart(3, "0")}`, "org-voz"),
        provider: "wacalls",
        waha_session_name: null,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        ...sessaoWaha(`${i % 2 === 0 ? "a" : "b"}-e2e-${String(i + 1).padStart(2, "0")}`, "org-teste"),
        waha_session_name: NOMES_DE_SESSAO_E2E[i % NOMES_DE_SESSAO_E2E.length],
      })),
      // As únicas três sondáveis, e todas depois das 140 primeiras linhas.
      sessaoWaha("z-real-01", "org-real"),
      sessaoWaha("z-real-02", "org-real"),
      sessaoWaha("z-real-03", "org-real"),
    ];

    const rodada = await rodar();

    expect(
      duble.estado.sondadas,
      "as três conexões reais têm de ser sondadas: voz e seed são categoria e não podem " +
        "ocupar os 50 lugares (o filtro era aplicado DEPOIS do limite)",
    ).toEqual(["org_org-real_z-real-01", "org_org-real_z-real-02", "org_org-real_z-real-03"]);
    expect(rodada.verificadas).toBe(3);
    expect(rodada.ignoradas).toBe(140);
  });

  it("a vez é carimbada mesmo quando a sonda lança: uma sessão problemática não fica na cabeça da fila", async () => {
    duble.estado.linhas = [
      { ...sessaoWaha("a-futuro", "org-a"), provider: "provider-do-futuro", waha_session_name: null },
      sessaoWaha("b-real", "org-b"),
    ];

    const primeira = await rodar();

    expect(primeira.verificadas, "o provider desconhecido não derruba a rodada").toBe(1);
    expect(
      duble.estado.linhas.find((l) => l.id === "a-futuro")?.health_probe_at,
      "a sessão que lançou tem de sair da cabeça da fila: sem o carimbo da tentativa, ela ocupa um " +
        "dos 50 lugares em toda rodada e a sonda que falha vira bloqueio permanente",
    ).not.toBeNull();
    expect(
      duble.estado.linhas.find((l) => l.id === "a-futuro")?.last_health_check_at,
      "e ela NÃO foi verificada: a que lançou não tem resposta do transporte",
    ).toBeNull();
  });
});
