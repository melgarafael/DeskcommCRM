/**
 * #5411 — os dois defeitos de FUSO da rota do lote, no nível da resposta.
 *
 *   1. sem `ritmo.fuso` no corpo, as vagas caem na janela do
 *      `organizations.timezone` — não no literal "America/Sao_Paulo" que o
 *      schema antigo injetava em silêncio;
 *   2. `ritmo.fuso` inexistente responde 422 `validation_failed` — antes o
 *      `Intl.DateTimeFormat` lançava `RangeError` e a rota saía 500.
 *
 * E fixa o contrato de `simular: true`: responde a prévia sem inscrever ninguém.
 */
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  adminFrom: vi.fn(),
  enroll: vi.fn(),
  sessoes: [] as Array<{ id: string; display_name: string | null; phone_number: string | null }>,
  filtrosDaSessao: [] as Array<[string, unknown]>,
  /** A leitura do nome dos números responde este erro. */
  erroDasSessoes: null as { message: string; code?: string } | null,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.auth }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) =>
      tabela === "channel_sessions" ? sessoesDaOrg() : mocks.adminFrom(tabela),
  }),
}));
vi.mock("@/lib/followup/enroll", () => ({ enrollFollowupFlow: mocks.enroll }));

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";
import { logger } from "@/lib/logger";

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const FLUXO = "f0000000-0000-4000-8000-0000000000aa";
// Na conversa, o "número" é o `channel_session_id` — um UUID, como no banco.
const NUMERO = "5e550000-0000-4000-8000-000000000001";
const CONTATOS = [
  "c0000000-0000-4000-8000-000000000001",
  "c0000000-0000-4000-8000-000000000002",
];
const LEADS = [
  "a0000000-0000-4000-8000-000000000001",
  "a0000000-0000-4000-8000-000000000002",
  "a0000000-0000-4000-8000-000000000003",
];
const LEAD_SEM_CONTATO = "a0000000-0000-4000-8000-000000000004";

/** `organizations` — a leitura do fuso da organização. */
function orgComFuso(timezone: string | null) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: { timezone }, error: null }),
  };
  return chain;
}

/**
 * `crm_leads` — resolve `contact_id` do negócio NA ORGANIZAÇÃO. Registra os
 * filtros aplicados para a prova de tenancy (`organization_id` = ORG).
 */
function leadsDaOrg(mapa: Record<string, string | null>, filtros?: Array<[string, unknown]>) {
  let id: string | null = null;
  const chain = {
    select: () => chain,
    eq: (campo: string, valor: unknown) => {
      filtros?.push([campo, valor]);
      if (campo === "id" && typeof valor === "string") id = valor;
      return chain;
    },
    maybeSingle: async () => ({
      data: id !== null && mapa[id] !== undefined ? { contact_id: mapa[id] } : null,
      error: null,
    }),
  };
  return chain;
}

/** `channel_sessions` — o nome do número; registra os filtros para a prova de tenancy. */
function sessoesDaOrg() {
  const chain = {
    select: () => chain,
    eq: (campo: string, valor: unknown) => {
      mocks.filtrosDaSessao.push([campo, valor]);
      return chain;
    },
    in: async (_campo: string, ids: string[]) =>
      mocks.erroDasSessoes
        ? { data: null, error: mocks.erroDasSessoes }
        : { data: mocks.sessoes.filter((s) => ids.includes(s.id)), error: null },
  };
  return chain;
}

/** `conversations` — o número de saída de cada contato. */
function conversaDoContato() {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: { channel_session_id: NUMERO }, error: null }),
  };
  return chain;
}

function pedido(corpo: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/v1/ai/followups/enrollments/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pointer_id: FLUXO, contact_ids: CONTATOS, ...corpo }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessoes = [{ id: NUMERO, display_name: "Vendas", phone_number: "5511900000001" }];
  mocks.filtrosDaSessao = [];
  mocks.erroDasSessoes = null;
  mocks.adminFrom.mockImplementation((tabela: string) =>
    tabela === "organizations" ? orgComFuso("America/Manaus") : conversaDoContato(),
  );
  mocks.enroll.mockResolvedValue({ ok: true, enrollment: { id: "e-1" } });
  mocks.auth.mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  });
});

describe("POST .../enrollments/bulk — fuso (#5411)", () => {
  it("sem ritmo no corpo, usa o fuso da organização (Manaus), não São Paulo", async () => {
    const res = await POST(pedido({ simular: true }));
    const body = (await res.json()) as {
      data: { previa: Array<{ fuso: string; primeiro_inicio: string }> };
    };

    expect(res.status).toBe(200);
    expect(body.data.previa[0]!.fuso).toBe("America/Manaus");

    // 10h de parede em Manaus (UTC-4 no verão) — se a rota tivesse usado São
    // Paulo (UTC-3), a parede seria 11h. A régua é a parede no fuso da org.
    const parede = wallClock(new Date(body.data.previa[0]!.primeiro_inicio), "America/Manaus");
    expect([parede.h, parede.mi]).toEqual([10, 0]);
  });

  it("ritmo sem fuso também cai no fuso da organização", async () => {
    const res = await POST(pedido({ simular: true, ritmo: { por_dia: 5 } }));
    const body = (await res.json()) as { data: { previa: Array<{ fuso: string }> } };

    expect(res.status).toBe(200);
    expect(body.data.previa[0]!.fuso).toBe("America/Manaus");
  });

  it("fuso inexistente responde 422 validation_failed e NÃO inscreve (não é 500)", async () => {
    const res = await POST(
      pedido({ ritmo: { fuso: "America/Asunción" } }), // o acento que o Intl recusa
    );
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("validation_failed");
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it("simular: true devolve a prévia e não chama a inscrição", async () => {
    const res = await POST(pedido({ simular: true, ritmo: { fuso: "America/Sao_Paulo" } }));
    const body = (await res.json()) as {
      data: { simulado: boolean; total: number; previa: unknown[] };
    };

    expect(res.status).toBe(200);
    expect(body.data.simulado).toBe(true);
    expect(body.data.total).toBe(2);
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it("a prévia traz o NOME do número, lido da sessão da org — não o UUID", async () => {
    const res = await POST(pedido({ simular: true }));
    const body = (await res.json()) as {
      data: { previa: Array<{ numero: string; rotulo?: string }> };
    };

    expect(res.status).toBe(200);
    expect(body.data.previa[0]!.rotulo).toBe("Vendas");
    expect(mocks.filtrosDaSessao).toContainEqual(["organization_id", ORG]);

    // Sessão sem apelido cai no telefone, como na tela de canais.
    mocks.sessoes = [{ id: NUMERO, display_name: null, phone_number: "5511900000001" }];
    const res2 = await POST(pedido({ ritmo: { fuso: "America/Sao_Paulo" } }));
    const body2 = (await res2.json()) as { data: { previa: Array<{ rotulo?: string }> } };
    expect(body2.data.previa[0]!.rotulo).toBe("5511900000001");
  });

  it("contato sem conversa cai no grupo sem número, rotulado — nunca o literal sem_numero", async () => {
    mocks.adminFrom.mockImplementation((tabela: string) => {
      if (tabela === "organizations") return orgComFuso("America/Manaus");
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return chain;
    });

    const res = await POST(pedido({ simular: true }));
    const body = (await res.json()) as {
      data: { previa: Array<{ numero: string; rotulo?: string }> };
    };

    expect(body.data.previa).toHaveLength(1);
    expect(body.data.previa[0]!.rotulo).toBe("Sem número");
  });

  it("sem simular, inscreve de verdade (201)", async () => {
    const res = await POST(pedido({ ritmo: { fuso: "America/Sao_Paulo" } }));

    expect(res.status).toBe(201);
    expect(mocks.enroll).toHaveBeenCalledTimes(2);
  });
});

describe("POST .../enrollments/bulk — lead_ids resolvidos na organização (#5411)", () => {
  it("resolve crm_leads.contact_id dentro da org e junta negócios do mesmo contato", async () => {
    const filtros: Array<[string, unknown]> = [];
    mocks.adminFrom.mockImplementation((tabela: string) => {
      if (tabela === "organizations") return orgComFuso("America/Sao_Paulo");
      if (tabela === "crm_leads") {
        return leadsDaOrg(
          {
            [LEADS[0]!]: CONTATOS[0]!,
            [LEADS[1]!]: CONTATOS[0]!, // mesmo contato do primeiro negócio
            [LEADS[2]!]: CONTATOS[1]!,
          },
          filtros,
        );
      }
      return conversaDoContato();
    });

    const res = await POST(
      pedido({
        contact_ids: undefined,
        lead_ids: LEADS,
        ritmo: { fuso: "America/Sao_Paulo" },
      }),
    );
    const body = (await res.json()) as {
      data: {
        aceitos: number;
        recusados: number;
        itens: Array<{ lead_id?: string; contact_id: string | null; ok: boolean }>;
      };
    };

    expect(res.status).toBe(201);
    expect(body.data.aceitos).toBe(2); // contato repetido juntado
    expect(body.data.recusados).toBe(0);
    // A consulta do negócio é presa à organização ativa.
    expect(filtros).toContainEqual(["organization_id", ORG]);
    // A inscrição recebe o CONTATO resolvido, não o id do negócio.
    expect(mocks.enroll).toHaveBeenCalledTimes(2);
    const contatosInscritos = mocks.enroll.mock.calls.map(
      (chamada: Array<{ contactId: string }>) => chamada[1]!.contactId,
    );
    expect(contatosInscritos).toEqual(CONTATOS);
    expect(body.data.itens.map((i) => i.contact_id)).toEqual(CONTATOS);
  });

  it("negócio sem contato vira recusa com motivo, sem derrubar o lote", async () => {
    mocks.adminFrom.mockImplementation((tabela: string) => {
      if (tabela === "organizations") return orgComFuso("America/Sao_Paulo");
      if (tabela === "crm_leads") {
        return leadsDaOrg({
          [LEADS[0]!]: CONTATOS[0]!,
          [LEAD_SEM_CONTATO]: null,
        });
      }
      return conversaDoContato();
    });

    const res = await POST(
      pedido({
        contact_ids: undefined,
        lead_ids: [LEADS[0], LEAD_SEM_CONTATO],
        ritmo: { fuso: "America/Sao_Paulo" },
      }),
    );
    const body = (await res.json()) as {
      data: {
        aceitos: number;
        recusados: number;
        itens: Array<{ lead_id?: string; contact_id: string | null; ok: boolean; motivo?: string }>;
      };
    };

    expect(res.status).toBe(201);
    expect(body.data.aceitos).toBe(1);
    expect(body.data.recusados).toBe(1);
    expect(body.data.itens).toContainEqual({
      lead_id: LEAD_SEM_CONTATO,
      contact_id: null,
      ok: false,
      motivo: "sem_contato",
    });
    expect(mocks.enroll).toHaveBeenCalledTimes(1);
  });

  it("a prévia com lead_ids também resolve contatos, junta repetidos e lista as recusas", async () => {
    mocks.adminFrom.mockImplementation((tabela: string) => {
      if (tabela === "organizations") return orgComFuso("America/Sao_Paulo");
      if (tabela === "crm_leads") {
        return leadsDaOrg({
          [LEADS[0]!]: CONTATOS[0]!,
          [LEADS[1]!]: CONTATOS[0]!,
          [LEADS[2]!]: CONTATOS[1]!,
          [LEAD_SEM_CONTATO]: null,
        });
      }
      return conversaDoContato();
    });

    const res = await POST(
      pedido({
        contact_ids: undefined,
        lead_ids: [...LEADS, LEAD_SEM_CONTATO],
        simular: true,
        ritmo: { fuso: "America/Sao_Paulo" },
      }),
    );
    const body = (await res.json()) as {
      data: {
        simulado: boolean;
        total: number;
        recusas: Array<{ lead_id?: string; ok: boolean; motivo?: string }>;
      };
    };

    expect(res.status).toBe(200);
    expect(body.data.simulado).toBe(true);
    expect(body.data.total).toBe(2);
    expect(body.data.recusas).toEqual([
      { lead_id: LEAD_SEM_CONTATO, contact_id: null, ok: false, motivo: "sem_contato" },
    ]);
    expect(mocks.enroll).not.toHaveBeenCalled();
  });
});

/**
 * Uma leitura do lote que não responde sai no envelope de erro da API, com o
 * `request_id`, e a causa fica no log. Quando parte do lote já entrou, a
 * resposta diz isso em vez de mandar repetir — e, com parte do lote dentro, o
 * mesmo vale para qualquer exceção.
 */
describe("POST .../enrollments/bulk — uma leitura do lote não responde", () => {
  const DETALHE = "detalhe-sentinela do teste 9c4e, linha 7";
  const ERRO = { message: DETALHE, code: "57014" };
  const ROTULO = "[followups/bulk] o lote não concluiu";

  /** Leitura de uma linha que responde bem até a chamada `falhaNa` (1 = a primeira) e, dali em diante, o erro. */
  function leituraQueFalha(falhaNa = 1) {
    let chamadas = 0;
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        chamadas += 1;
        return chamadas >= falhaNa ? { data: null, error: ERRO } : { data: { channel_session_id: NUMERO }, error: null };
      },
    };
    return chain;
  }

  function comTabela(tabela: string, leitura: unknown) {
    mocks.adminFrom.mockImplementation((t: string) =>
      t === tabela ? leitura : t === "organizations" ? orgComFuso("America/Manaus") : conversaDoContato(),
    );
  }

  /** Chama a rota e devolve o que importa de uma resposta de erro, com o log espiado. */
  async function chamar(corpo: Record<string, unknown>) {
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const res = await POST(pedido(corpo));
    const body = (await res.json()) as { error: { code: string; message: string } };
    const linhas = noLog.mock.calls.map(([rotulo, campos]) => ({ rotulo, ...(campos as Record<string, unknown>) }));
    noLog.mockRestore();
    return { status: res.status, erro: body.error, corpo: JSON.stringify(body), requestId: res.headers.get("X-Request-Id"), linhas };
  }

  it("antes de qualquer inscrição: 500 no envelope, manda tentar de novo e leva o request_id", async () => {
    comTabela("conversations", leituraQueFalha());

    const r = await chamar({ ritmo: { fuso: "America/Sao_Paulo" } });

    expect(r.status).toBe(500);
    expect(r.erro.code).toBe("internal_error");
    expect(r.erro.message).toContain("Tente de novo");
    expect(r.erro.message).toContain(`request_id ${r.requestId} `);
    expect(r.corpo).not.toContain(DETALHE);
    expect(mocks.enroll).not.toHaveBeenCalled();
    expect(r.linhas).toContainEqual(
      expect.objectContaining({
        rotulo: ROTULO,
        onde: "conversations",
        organization_id: ORG,
        requestId: r.requestId,
        inscritos: 0,
        error: DETALHE,
        code: "57014",
      }),
    );
  });

  it("depois de parte do lote entrar: a resposta diz quantos já entraram e não manda tentar de novo", async () => {
    comTabela("conversations", leituraQueFalha(2));

    const r = await chamar({ ritmo: { fuso: "America/Sao_Paulo" } });

    expect(mocks.enroll).toHaveBeenCalledTimes(1);
    expect(r.status).toBe(500);
    expect(r.erro.code).toBe("internal_error");
    expect(r.erro.message).toContain("JÁ foi inscrita");
    expect(r.erro.message).toContain("(1 contato(s))");
    expect(r.erro.message).not.toMatch(/tente de novo/i);
    expect(r.erro.message).toContain(`request_id ${r.requestId} `);
    expect(r.corpo).not.toContain(DETALHE);
    expect(r.linhas).toContainEqual(expect.objectContaining({ rotulo: ROTULO, onde: "conversations", inscritos: 1, error: DETALHE }));
  });

  it("o nome do número não foi lido depois das inscrições: a resposta conta o lote inteiro", async () => {
    mocks.erroDasSessoes = ERRO;

    const r = await chamar({ ritmo: { fuso: "America/Sao_Paulo" } });

    expect(mocks.enroll).toHaveBeenCalledTimes(2);
    expect(r.status).toBe(500);
    expect(r.erro.message).toContain("(2 contato(s))");
    expect(r.erro.message).not.toMatch(/tente de novo/i);
    expect(r.corpo).not.toContain(DETALHE);
    expect(r.linhas).toContainEqual(
      expect.objectContaining({ rotulo: ROTULO, onde: "channel_sessions", requestId: r.requestId, inscritos: 2, error: DETALHE }),
    );
  });

  it("na simulação nada foi inscrito: a mesma leitura manda tentar de novo", async () => {
    mocks.erroDasSessoes = ERRO;

    const r = await chamar({ simular: true });

    expect(mocks.enroll).not.toHaveBeenCalled();
    expect(r.status).toBe(500);
    expect(r.erro.message).toContain("Tente de novo");
    expect(r.corpo).not.toContain(DETALHE);
  });

  it("o negócio do lote não foi lido: 500 no envelope, e a causa fica no log", async () => {
    comTabela("crm_leads", leituraQueFalha());

    const r = await chamar({ contact_ids: undefined, lead_ids: LEADS, simular: true });

    expect(r.status).toBe(500);
    expect(r.erro.code).toBe("internal_error");
    expect(r.corpo).not.toContain(DETALHE);
    expect(r.linhas).toContainEqual(expect.objectContaining({ rotulo: ROTULO, onde: "crm_leads", requestId: r.requestId, error: DETALHE }));
  });

  it("a inscrição lança com parte do lote já dentro: a resposta sai no envelope e diz quantos já entraram", async () => {
    mocks.enroll.mockResolvedValueOnce({ ok: true, enrollment: { id: "e-1" } }).mockRejectedValueOnce(new Error(DETALHE));

    const r = await chamar({ ritmo: { fuso: "America/Sao_Paulo" } });

    expect(mocks.enroll).toHaveBeenCalledTimes(2);
    expect(r.status).toBe(500);
    expect(r.erro.code).toBe("internal_error");
    expect(r.erro.message).toContain("JÁ foi inscrita");
    expect(r.erro.message).toContain("(1 contato(s))");
    expect(r.erro.message).not.toMatch(/tente de novo/i);
    expect(r.erro.message).toContain(`request_id ${r.requestId} `);
    expect(r.corpo).not.toContain(DETALHE);
    expect(r.linhas).toContainEqual(
      expect.objectContaining({ rotulo: ROTULO, onde: "excecao", requestId: r.requestId, inscritos: 1, error: DETALHE }),
    );
  });

  it("CONTROLE: a inscrição lança antes de qualquer contato entrar: a exceção segue subindo", async () => {
    mocks.enroll.mockRejectedValueOnce(new Error("service_boundary_stale"));

    await expect(POST(pedido({ ritmo: { fuso: "America/Sao_Paulo" } }))).rejects.toThrow("service_boundary_stale");
  });

  it("o fuso da organização não foi lido: a frase de sempre, e a causa fica no log", async () => {
    comTabela("organizations", leituraQueFalha());

    const r = await chamar({ simular: true });

    expect(r.status).toBe(500);
    expect(r.erro.message).toBe("Não foi possível ler o fuso da organização.");
    expect(r.linhas).toContainEqual(
      expect.objectContaining({ rotulo: ROTULO, onde: "organizations", organization_id: ORG, requestId: r.requestId, error: DETALHE }),
    );
  });
});
