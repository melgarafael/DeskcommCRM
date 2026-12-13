import { render } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { ActivityTab } from "@/app/app/webhooks/_components/ActivityTab";
import type { AutomationRuleRunRow } from "@/hooks/webhooks/useAutomationRules";
import {
  falhaDeExecucaoParaRecibo,
  resultadoParaRecibo,
} from "@/lib/automation/resultado-para-recibo";
import { execucoesDasRegras } from "@/lib/operacao/regras-automaticas";

const estado = vi.hoisted(() => ({ runs: [] as AutomationRuleRunRow[] }));
vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useAutomationRuns: () => ({ data: { data: estado.runs }, isLoading: false, refetch: vi.fn() }),
  useResendAutomationRun: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useLocaleDeData: () => undefined,
  useTagDeIdioma: () => "pt-BR",
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const PESSOAL = "Pessoa Sintética pessoa.sintetica@example.test +5511999990000";

/** Leitura dublada; o componente e a operação usada pelo MCP são os reais.
 * A prova de RLS/duas organizações continua sendo a de Postgres, não este dublê.
 */
async function lerNosDoisLados(acao: AutomationRuleRunRow["actions_result"][number]) {
  const run: AutomationRuleRunRow = {
    id: "recibo-sintetico",
    organization_id: "empresa-sintetica",
    rule_id: "regra-sintetica",
    event_id: null,
    status: "failed",
    actions_result: [acao],
    error: null,
    created_at: "2026-10-26T12:00:00Z",
    automation_rules: { name: "Regra sintética" },
  };
  const consulta = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: [run], error: null }).then(ok),
  };
  const supabase = { from: vi.fn().mockReturnValue(consulta) } as unknown as SupabaseClient;
  const operacao = await execucoesDasRegras(
    {
      supabase,
      organizationId: run.organization_id,
      actor: { type: "user", id: "operador-sintetico" },
      requestId: "pedido-sintetico",
    },
    { limite: 10 },
  );
  expect(consulta.eq).toHaveBeenCalledWith("organization_id", run.organization_id);
  estado.runs = [run];
  const tela = render(<ActivityTab />);
  return { operacao, texto: tela.container.textContent ?? "" };
}

describe("o recibo protegido conserva uma causa útil para a tela e a operação do MCP", () => {
  it("explains a rejected SMTP recipient in the activity receipt", async () => {
    const { texto } = await lerNosDoisLados(
      resultadoParaRecibo({ type: "send_email", status: "failed", error: "destinatario_recusado" }),
    );
    expect(texto).toContain("Confira o endereço do destinatário");
  });

  it("a exceção mantém classe e código técnico nos dois leitores, sem a frase pessoal", async () => {
    const erro = Object.assign(new TypeError(PESSOAL), { code: "ECONNRESET" });
    const { texto, operacao } = await lerNosDoisLados(
      falhaDeExecucaoParaRecibo("call_webhook", erro),
    );
    expect(texto).toContain("Não foi possível concluir a ação");
    expect(texto).toContain("Detalhe técnico: TypeError · ECONNRESET");
    expect(operacao[0]?.falhas).toEqual([{ acao: "call_webhook", erro: "ECONNRESET" }]);
    expect(texto).not.toContain(PESSOAL);
    expect(JSON.stringify(operacao)).not.toContain(PESSOAL);
  });

  it("a resposta privada só pulou por motivo esperado: MCP diz skipped, guarda o motivo e o filtro de falhas a exclui", async () => {
    const runEsperado = {
      id: "run-esperado",
      organization_id: "empresa-sintetica",
      rule_id: "regra-sintetica",
      event_id: null,
      status: "failed",
      actions_result: [
        {
          type: "reply_private_comment",
          status: "skipped",
          detail: { reason: "janela_de_7_dias_expirada" },
        },
      ],
      error: null,
      created_at: "2026-12-13T10:00:00Z",
      automation_rules: { name: "Regra sintética" },
    };
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      range: vi.fn().mockReturnThis(),
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: [runEsperado], error: null }).then(ok),
    };
    const supabase = { from: vi.fn().mockReturnValue(consulta) } as unknown as SupabaseClient;
    const deps = {
      supabase,
      organizationId: runEsperado.organization_id,
      actor: { type: "user" as const, id: "operador-sintetico" },
      requestId: "pedido-sintetico",
    };

    const todos = await execucoesDasRegras(deps, { limite: 10 });
    expect(todos[0]).toMatchObject({
      status: "skipped",
      falhas: [],
      motivos: ["janela_de_7_dias_expirada"],
    });

    const soFalhas = await execucoesDasRegras(deps, { limite: 10, apenasFalhas: true });
    expect(soFalhas).toEqual([]);
    expect(consulta.in).toHaveBeenCalledWith("status", ["failed", "partial"]);
  });

  it("run misto: preserva a falha real e o motivo esperado; only_failures não o esconde", async () => {
    const runMisto = {
      id: "run-misto",
      organization_id: "empresa-sintetica",
      rule_id: "regra-sintetica",
      event_id: null,
      status: "partial",
      actions_result: [
        {
          type: "reply_private_comment",
          status: "skipped",
          detail: { reason: "comentario_ja_respondido" },
        },
        { type: "add_tag", status: "failed", error: "falha_do_provedor" },
      ],
      error: null,
      created_at: "2026-12-13T10:00:00Z",
      automation_rules: { name: "Regra sintética" },
    };
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      range: vi.fn().mockReturnThis(),
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: [runMisto], error: null }).then(ok),
    };
    const supabase = { from: vi.fn().mockReturnValue(consulta) } as unknown as SupabaseClient;
    const [execucao] = await execucoesDasRegras(
      {
        supabase,
        organizationId: runMisto.organization_id,
        actor: { type: "user", id: "operador-sintetico" },
        requestId: "pedido-sintetico",
      },
      { limite: 10, apenasFalhas: true },
    );
    expect(execucao).toMatchObject({
      status: "partial",
      falhas: [{ acao: "add_tag", erro: "falha_do_provedor" }],
      motivos: ["comentario_ja_respondido"],
    });
  });

  it("a falha com motivo conhecido mantém a explicação da ação, sem o texto do transporte", async () => {
    const { texto, operacao } = await lerNosDoisLados(
      resultadoParaRecibo({
        type: "notify_team",
        status: "failed",
        detail: { reason: "whatsapp_falhou", error: PESSOAL },
      }),
    );
    expect(texto).toContain("Detalhe técnico: whatsapp_falhou");
    expect(texto).not.toContain("Não foi possível concluir a ação");
    expect(operacao[0]?.falhas).toEqual([{ acao: "notify_team", erro: "whatsapp_falhou" }]);
    expect(texto).not.toContain(PESSOAL);
    expect(JSON.stringify(operacao)).not.toContain(PESSOAL);
  });
});

describe("MCP only_failures com paginação real", () => {
  type Execucao = {
    id: string;
    status: string;
    created_at: string;
    rule_id: string;
    actions_result: Array<Record<string, unknown>>;
    error: string | null;
    automation_rules: { name: string };
    organization_id: string;
  };

  function pulou(id: string, quando: string, rule = "regra-1"): Execucao {
    return {
      id,
      status: "failed",
      created_at: quando,
      rule_id: rule,
      actions_result: [
        {
          type: "reply_private_comment",
          status: "skipped",
          detail: { reason: "janela_de_7_dias_expirada" },
        },
      ],
      error: null,
      automation_rules: { name: "Regra" },
      organization_id: "empresa-sintetica",
    };
  }

  function falhou(id: string, quando: string, rule = "regra-1"): Execucao {
    return {
      id,
      status: "failed",
      created_at: quando,
      rule_id: rule,
      actions_result: [
        {
          type: "reply_private_comment",
          status: "failed",
          error: "canal_indisponivel",
          detail: { reason: "canal_indisponivel" },
        },
      ],
      error: null,
      automation_rules: { name: "Regra" },
      organization_id: "empresa-sintetica",
    };
  }

  /**
   * Dublê que faz o que o PostgREST faz: filtra, ordena de forma estável,
   * trunca por limit/range e só então devolve. Em especial ele NÃO devolve
   * tudo e deixa o teste "achar" que a paginação funcionou.
   */
  function banco(
    linhas: Execucao[],
    regra = "regra-1",
    aoLer?: (leitura: number) => void,
  ) {
    const iguais: Array<[string, unknown]> = [];
    const listas: Array<[string, unknown[]]> = [];
    const ordens: Array<{ coluna: string; ascending: boolean }> = [];
    let limite: number | null = null;
    let faixa: [number, number] | null = null;
    let cursor: { criado: string; id: string } | null = null;
    let leituras = 0;

    const consulta: Record<string, unknown> = {
      select: () => consulta,
      eq: (coluna: string, valor: unknown) => {
        iguais.push([coluna, valor]);
        return consulta;
      },
      in: (coluna: string, valores: unknown[]) => {
        listas.push([coluna, valores]);
        return consulta;
      },
      order: (coluna: string, opcoes?: { ascending?: boolean }) => {
        ordens.push({ coluna, ascending: opcoes?.ascending !== false });
        return consulta;
      },
      limit: (n: number) => {
        limite = n;
        return consulta;
      },
      range: (de: number, ate: number) => {
        faixa = [de, ate];
        return consulta;
      },
      or: (filtro: string) => {
        const m = /^created_at\.lt\.\"([^\"]+)\",and\(created_at\.eq\.\"([^\"]+)\",id\.lt\.([^)]+)\)$/.exec(
          filtro,
        );
        if (m) cursor = { criado: m[1]!, id: m[3]! };
        return consulta;
      },
      then: (ok: (v: unknown) => unknown) => {
        leituras += 1;
        aoLer?.(leituras);
        let dados = linhas.filter(
          (l) =>
            iguais.every(([c, v]) => (l as unknown as Record<string, unknown>)[c] === v) &&
            listas.every(([c, vs]) =>
              vs.includes((l as unknown as Record<string, unknown>)[c]),
            ) &&
            (cursor === null ||
              String((l as unknown as Record<string, unknown>).created_at) < cursor.criado ||
              (String((l as unknown as Record<string, unknown>).created_at) === cursor.criado &&
                String((l as unknown as Record<string, unknown>).id) < cursor.id)),
        );
        const criterios =
          ordens.length > 0 ? ordens : [{ coluna: "created_at", ascending: false }];
        dados = [...dados].sort((a, b) => {
          for (const { coluna, ascending } of criterios) {
            const va = String((a as unknown as Record<string, unknown>)[coluna] ?? "");
            const vb = String((b as unknown as Record<string, unknown>)[coluna] ?? "");
            if (va !== vb) return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
          }
          return 0;
        });
        if (faixa) dados = dados.slice(faixa[0], faixa[1] + 1);
        else if (limite !== null) dados = dados.slice(0, limite);
        return Promise.resolve({ data: dados, error: null }).then(ok);
      },
    };

    const supabase = {
      from: (tabela: string) => {
        if (tabela !== "automation_rules") return consulta;
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: { id: regra, organization_id: "empresa-sintetica", name: "Regra" },
            error: null,
          }),
        };
        return q;
      },
    } as unknown as SupabaseClient;
    return supabase;
  }

  const deps = (supabase: SupabaseClient) => ({
    supabase,
    organizationId: "empresa-sintetica",
    actor: { type: "user" as const, id: "operador-sintetico" },
    requestId: "pedido-sintetico",
  });

  it("limit=1: um pulo recente não esconde a falha real mais antiga", async () => {
    const linhas = [
      pulou("pulo-recente", "2026-12-13T10:00:01Z"),
      falhou("falha-antiga", "2026-12-13T10:00:00Z"),
    ];
    const r = await execucoesDasRegras(deps(banco(linhas)), { limite: 1, apenasFalhas: true });
    expect(r.map((e) => e.id)).toEqual(["falha-antiga"]);
    expect(r[0]?.status).toBe("failed");
  });

  it("default 20: 20 pulos recentes não escondem a falha anterior", async () => {
    const linhas = [
      ...Array.from({ length: 20 }, (_, i) =>
        pulou(`pulo-${String(i).padStart(2, "0")}`, `2026-12-13T11:00:${String(59 - i).padStart(2, "0")}Z`),
      ),
      falhou("falha-antes", "2026-12-13T10:00:00Z"),
    ];
    const r = await execucoesDasRegras(deps(banco(linhas)), { limite: 20, apenasFalhas: true });
    expect(r.map((e) => e.id)).toEqual(["falha-antes"]);
  });

  it("paginação com o MESMO created_at não perde nem repete a falha", async () => {
    const quando = "2026-12-13T10:00:00Z";
    const linhas = [
      ...Array.from({ length: 101 }, (_, i) =>
        pulou(`a${String(i).padStart(3, "0")}`, quando),
      ),
      falhou("a000-falha", quando),
    ];
    // `a101`..`a001` vêm antes; a falha `a000` só aparece depois da primeira
    // página (o id desempata a mesma data).
    const r = await execucoesDasRegras(deps(banco(linhas)), { limite: 1, apenasFalhas: true });
    expect(r.map((e) => e.id)).toEqual(["a000-falha"]);
  });

  it("sem falha real: only_failures devolve vazio e a lista normal mostra o ignorado", async () => {
    const linhas = [pulou("so-pulo", "2026-12-13T10:00:00Z")];
    const supabase = banco(linhas);
    const soFalhas = await execucoesDasRegras(deps(supabase), { limite: 5, apenasFalhas: true });
    expect(soFalhas).toEqual([]);
    const normal = await execucoesDasRegras(deps(supabase), { limite: 5 });
    expect(normal[0]).toMatchObject({
      id: "so-pulo",
      status: "skipped",
      motivos: ["janela_de_7_dias_expirada"],
    });
  });

  it("execução mista: preserva a falha real e o motivo esperado", async () => {
    const mista: Execucao = {
      ...pulou("mista", "2026-12-13T10:00:00Z"),
      status: "partial",
      actions_result: [
        { type: "reply_private_comment", status: "skipped", detail: { reason: "comentario_ja_respondido" } },
        { type: "add_tag", status: "failed", error: "falha_do_provedor" },
      ],
    };
    const r = await execucoesDasRegras(deps(banco([mista])), { limite: 5, apenasFalhas: true });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      status: "partial",
      falhas: [{ acao: "add_tag", erro: "falha_do_provedor" }],
      motivos: ["comentario_ja_respondido"],
    });
  });

  it("filtro por regra continua valendo: não devolve falha de outra regra", async () => {
    const linhas = [
      falhou("outra-regra", "2026-12-13T10:00:00Z", "regra-2"),
      falhou("minha-regra", "2026-12-13T09:00:00Z", "regra-1"),
    ];
    const r = await execucoesDasRegras(deps(banco(linhas)), {
      ruleId: "regra-1",
      limite: 5,
      apenasFalhas: true,
    });
    expect(r.map((e) => e.id)).toEqual(["minha-regra"]);
  });

  it("sucesso + pulo esperado da resposta privada não ocupa only_failures", async () => {
    const combinada: Execucao = {
      ...pulou("tag-e-pulo", "2026-12-13T10:00:00Z"),
      status: "partial",
      actions_result: [
        { type: "add_tag", status: "success" },
        {
          type: "reply_private_comment",
          status: "skipped",
          detail: { reason: "comentario_ja_respondido" },
        },
      ],
    };
    const supabase = banco([combinada]);
    const soFalhas = await execucoesDasRegras(deps(supabase), { limite: 20, apenasFalhas: true });
    expect(soFalhas).toEqual([]);
    const normal = await execucoesDasRegras(deps(supabase), { limite: 20 });
    expect(normal[0]).toMatchObject({ status: "partial", motivos: ["comentario_ja_respondido"] });
  });

  it("ai_decide que escolheu a resposta privada e pulou é ignorado, não falha", async () => {
    const decisao: Execucao = {
      ...pulou("decisao", "2026-12-13T10:00:00Z"),
      actions_result: [
        {
          type: "ai_decide",
          status: "skipped",
          detail: { reason: "comentario_ja_respondido", acao_alvo: "reply_private_comment" },
        },
      ],
    };
    const supabase = banco([decisao]);
    const soFalhas = await execucoesDasRegras(deps(supabase), { limite: 20, apenasFalhas: true });
    expect(soFalhas).toEqual([]);
    const normal = await execucoesDasRegras(deps(supabase), { limite: 20 });
    expect(normal[0]).toMatchObject({
      status: "skipped",
      falhas: [],
      motivos: ["comentario_ja_respondido"],
    });
  });

  it("20 decisões ignoradas não escondem uma falha real anterior", async () => {
    const linhas = [
      ...Array.from({ length: 20 }, (_, i) => ({
        ...pulou(`decisao-${String(i).padStart(2, "0")}`, `2026-12-13T11:00:${String(59 - i).padStart(2, "0")}Z`),
        actions_result: [
          {
            type: "ai_decide",
            status: "skipped",
            detail: { reason: "janela_de_7_dias_expirada", acao_alvo: "reply_private_comment" },
          },
        ],
      })),
      falhou("falha-real", "2026-12-13T10:00:00Z"),
    ];
    const r = await execucoesDasRegras(deps(banco(linhas)), { limite: 20, apenasFalhas: true });
    expect(r.map((e) => e.id)).toEqual(["falha-real"]);
  });
});


describe("MCP only_failures com cursor estável e inserção entre páginas", () => {
  type Execucao = {
    id: string;
    status: string;
    created_at: string;
    rule_id: string;
    actions_result: Array<Record<string, unknown>>;
    error: string | null;
    automation_rules: { name: string };
    organization_id: string;
  };
  const quando = (i: number) => new Date(1797160000000 - i * 1000).toISOString();
  const pulo = (id: string, i: number): Execucao => ({
    id,
    status: "failed",
    created_at: quando(i),
    rule_id: "regra-1",
    actions_result: [
      { type: "reply_private_comment", status: "skipped", detail: { reason: "janela_de_7_dias_expirada" } },
    ],
    error: null,
    automation_rules: { name: "Regra" },
    organization_id: "empresa-sintetica",
  });
  const falha = (id: string, i: number): Execucao => ({
    id,
    status: "failed",
    created_at: quando(i),
    rule_id: "regra-1",
    actions_result: [
      { type: "reply_private_comment", status: "failed", error: "canal_indisponivel" },
    ],
    error: null,
    automation_rules: { name: "Regra" },
    organization_id: "empresa-sintetica",
  });

  it("inserção entre páginas não repete a falha nem esconde a seguinte", async () => {
    const linhas: Execucao[] = [
      ...Array.from({ length: 99 }, (_, i) => pulo(`skip-${i}`, i)),
      falha("falha-a", 99),
      falha("falha-b", 100),
    ];
    // A segunda leitura acontece depois que uma execução nova entrou no topo.
    const supabase = (() => {
      const iguais: Array<[string, unknown]> = [];
      const listas: Array<[string, unknown[]]> = [];
      let cursor: { criado: string; id: string } | null = null;
      let leituras = 0;
      let faixa: [number, number] | null = null;
      const consulta: Record<string, unknown> = {
        select: () => consulta,
        eq: (c: string, v: unknown) => {
          iguais.push([c, v]);
          return consulta;
        },
        in: (c: string, vs: unknown[]) => {
          listas.push([c, vs]);
          return consulta;
        },
        order: () => consulta,
        limit: () => consulta,
        range: (a: number, b: number) => {
          faixa = [a, b];
          return consulta;
        },
        or: (filtro: string) => {
          const m = /^created_at\.lt\.\"([^\"]+)\",and\(created_at\.eq\.\"([^\"]+)\",id\.lt\.([^)]+)\)$/.exec(
            filtro,
          );
          if (m) cursor = { criado: m[1]!, id: m[3]! };
          return consulta;
        },
        then: (ok: (v: unknown) => unknown) => {
          leituras += 1;
          if (leituras === 2) linhas.unshift(pulo("novo-no-topo", -1));
          let dados = linhas.filter(
            (l) =>
              iguais.every(([c, v]) => (l as unknown as Record<string, unknown>)[c] === v) &&
              listas.every(([c, vs]) => vs.includes((l as unknown as Record<string, unknown>)[c])) &&
              (cursor === null ||
                l.created_at < cursor.criado ||
                (l.created_at === cursor.criado && l.id < cursor.id)),
          );
          dados = [...dados].sort((a, b) =>
            a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at),
          );
          if (faixa) dados = dados.slice(faixa[0], faixa[1] + 1);
          return Promise.resolve({ data: dados, error: null }).then(ok);
        },
      };
      return {
        from: (tabela: string) => {
          if (tabela !== "automation_rules") return consulta;
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({ data: { id: "regra-1", organization_id: "empresa-sintetica", name: "Regra" }, error: null }),
          };
          return q;
        },
      } as unknown as SupabaseClient;
    })();
    const out = await execucoesDasRegras(
      {
        supabase,
        organizationId: "empresa-sintetica",
        actor: { type: "user", id: "operador-sintetico" },
        requestId: "pedido-sintetico",
      },
      { limite: 2, apenasFalhas: true },
    );
    expect(out.map((e) => e.id)).toEqual(["falha-a", "falha-b"]);
  });
});
