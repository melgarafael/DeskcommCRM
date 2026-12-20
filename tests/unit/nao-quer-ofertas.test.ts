import { describe, expect, it } from "vitest";

import { ehPalavraDeOptOutIsolada } from "@/lib/opt-out/deteccao";
import {
  CATEGORIA_PADRAO_DO_FLUXO,
  bancoDaSaidaDoSupabase,
  decidirSaida,
  provaDeMarketingRespondido,
  textoDaConfirmacaoDeOfertas,
} from "@/lib/opt-out/saida-de-marketing";
import { corpoDoEnvio } from "@/lib/agent-engine/edge/crm/send-message";
import { enrollFollowupFlow } from "@/lib/followup/enroll";

describe("#6433 — «não quer ofertas»: a régua da saída", () => {
  it("palavra isolada em Marketing PROVADO aplica «não quer ofertas»", () => {
    expect(CATEGORIA_PADRAO_DO_FLUXO).toBe("marketing");
    expect(decidirSaida({ texto: "SAIR", categoria: "marketing" })).toBe("nao_quer_ofertas");
    expect(decidirSaida({ texto: "PARAR!", categoria: "marketing" })).toBe("nao_quer_ofertas");
    expect(decidirSaida({ texto: "stop", categoria: "marketing" })).toBe("nao_quer_ofertas");
  });

  it("SEM a prova de Marketing, a palavra isolada mantém o bloqueio total de hoje", () => {
    expect(decidirSaida({ texto: "SAIR", categoria: null })).toBe("bloqueio_total");
    expect(decidirSaida({ texto: "PARAR", categoria: undefined })).toBe("bloqueio_total");
    expect(decidirSaida({ texto: "stop", categoria: "servico" })).toBe("bloqueio_total");
  });

  it("pedido explícito de não receber mais nada aplica o bloqueio total, mesmo em Marketing", () => {
    expect(decidirSaida({ texto: "não me mande mais nada", categoria: "marketing" })).toBe(
      "bloqueio_total",
    );
    expect(decidirSaida({ texto: "pare de me mandar mensagem", categoria: "marketing" })).toBe(
      "bloqueio_total",
    );
    expect(ehPalavraDeOptOutIsolada("não me mande mais nada")).toBe(false);
    expect(ehPalavraDeOptOutIsolada("SAIR")).toBe(true);
  });

  it("frase que não é pedido de saída não muda nada", () => {
    expect(decidirSaida({ texto: "tem como parar a dor?", categoria: "marketing" })).toBe(
      "seguir",
    );
    expect(decidirSaida({ texto: "oi", categoria: "servico" })).toBe("seguir");
  });

  it("a confirmação diz só o que continua (lembretes de agenda e avisos de serviço), em pt e es", () => {
    const pt = textoDaConfirmacaoDeOfertas("pt-BR");
    const es = textoDaConfirmacaoDeOfertas("es");
    expect(pt).toContain("ofertas");
    expect(pt).toContain("lembretes de agenda");
    expect(pt).toContain("avisos de serviço");
    // Com a recusa em consent.marketing, a automação de WhatsApp também para:
    // a frase não pode prometer «confirmações» de forma geral.
    expect(pt).not.toContain("Confirmações");
    expect(es).toContain("ofertas");
    expect(es).toContain("recordatorios de agenda");
    expect(es).not.toBe(pt);
    expect(es).toMatch(/ya no vas a recibir/);
  });
});

describe("#6433 — a PROVA de que a mensagem respondida veio de fluxo de Marketing", () => {
  const base = {
    metadataDaConversa: {},
    enrollmentIdDaMensagem: "e-1",
    categoriaDoFluxoDaInscricao: "marketing",
  };

  it("inscrição de fluxo marketing numa conversa comum é prova de Marketing", () => {
    expect(provaDeMarketingRespondido(base)).toBe("marketing");
  });

  it("inscrição de fluxo de Serviço é prova de Serviço", () => {
    expect(provaDeMarketingRespondido({ ...base, categoriaDoFluxoDaInscricao: "servico" })).toBe(
      "servico",
    );
  });

  it("sem inscrição na mensagem: sem prova (bloqueio total)", () => {
    expect(provaDeMarketingRespondido({ ...base, enrollmentIdDaMensagem: null })).toBeNull();
    expect(provaDeMarketingRespondido({ ...base, enrollmentIdDaMensagem: "" })).toBeNull();
  });

  it("inscrição ou fluxo não achados: sem prova", () => {
    expect(provaDeMarketingRespondido({ ...base, categoriaDoFluxoDaInscricao: null })).toBeNull();
    expect(provaDeMarketingRespondido({ ...base, categoriaDoFluxoDaInscricao: undefined })).toBeNull();
  });

  it("conversa de PROSPECÇÃO não é prova de Marketing, mesmo com inscrição de fluxo marketing", () => {
    expect(
      provaDeMarketingRespondido({
        ...base,
        metadataDaConversa: { prospecting_campaign_id: "campanha-1" },
      }),
    ).toBeNull();
  });
});

describe("#6433 — o adaptador de produção lê a prova (null sem prova, nunca Marketing por omissão)", () => {
  type Admin = Parameters<typeof bancoDaSaidaDoSupabase>[0];

  function adminQue(leituras: {
    conversa?: unknown;
    mensagem?: unknown;
    inscricao?: unknown;
    pointer?: unknown;
  }): Admin {
    const dados: Record<string, unknown> = {
      conversations: leituras.conversa ?? null,
      messages: leituras.mensagem ?? null,
      followup_enrollments: leituras.inscricao ?? null,
      followup_flow_pointers: leituras.pointer ?? null,
    };
    return {
      from(tabela: string) {
        const consulta: Record<string, unknown> = {};
        consulta.select = () => consulta;
        consulta.eq = () => consulta;
        consulta.order = () => consulta;
        consulta.limit = () => consulta;
        consulta.maybeSingle = async () => ({ data: dados[tabela] ?? null, error: null });
        return consulta;
      },
    } as unknown as Admin;
  }

  function banco(leituras: Parameters<typeof adminQue>[0]) {
    return bancoDaSaidaDoSupabase(adminQue(leituras));
  }

  it("conversa sem mensagem outbound de follow-up: null (a palavra isolada bloqueia tudo)", async () => {
    expect(await banco({}).categoriaDaConversaRespondida("org-1", "conv-1")).toBeNull();
  });

  it("última mensagem outbound sem followup_enrollment_id: null", async () => {
    expect(
      await banco({
        conversa: { metadata: {} },
        mensagem: { metadata: { idempotency_key: "k" } },
      }).categoriaDaConversaRespondida("org-1", "conv-1"),
    ).toBeNull();
  });

  it("inscrição de fluxo marketing: marketing", async () => {
    expect(
      await banco({
        conversa: { metadata: {} },
        mensagem: { metadata: { followup_enrollment_id: "e-1" } },
        inscricao: { pointer_id: "p-1" },
        pointer: { categoria: "marketing" },
      }).categoriaDaConversaRespondida("org-1", "conv-1"),
    ).toBe("marketing");
  });

  it("conversa de prospecção: null mesmo com inscrição de fluxo marketing", async () => {
    expect(
      await banco({
        conversa: { metadata: { prospecting_campaign_id: "campanha-1" } },
        mensagem: { metadata: { followup_enrollment_id: "e-1" } },
        inscricao: { pointer_id: "p-1" },
        pointer: { categoria: "marketing" },
      }).categoriaDaConversaRespondida("org-1", "conv-1"),
    ).toBeNull();
  });

  it("inscrição de fluxo de Serviço: servico", async () => {
    expect(
      await banco({
        conversa: { metadata: {} },
        mensagem: { metadata: { followup_enrollment_id: "e-1" } },
        inscricao: { pointer_id: "p-1" },
        pointer: { categoria: "servico" },
      }).categoriaDaConversaRespondida("org-1", "conv-1"),
    ).toBe("servico");
  });

  it("sem conversa (null): null", async () => {
    expect(await banco({}).categoriaDaConversaRespondida("org-1", null)).toBeNull();
  });
});

describe("#6433 — inscrição de fluxo de Marketing é recusada para quem tem recusa de marketing", () => {
  const RECUSA = {
    granted: false,
    declined_at: "2026-12-20T12:00:00.000Z",
    motivo: "sem_interesse",
    origem: "conversa_de_marketing",
  };

  function supabaseComContato(consent: unknown, categoria?: string) {
    const consulta = (data: unknown) => ({
      eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }),
    });
    return {
      from(tabela: string) {
        if (tabela === "followup_flow_pointers") {
          return {
            select: () =>
              consulta({
                id: "p-1",
                status: "active",
                active_version_id: "v-1",
                surface: "followup",
                categoria,
              }),
          };
        }
        if (tabela === "contacts") {
          return { select: () => consulta({ id: "c-1", consent }) };
        }
        throw new Error(`tabela inesperada: ${tabela}`);
      },
    };
  }

  async function inscrever(consent: unknown, categoria?: string) {
    return enrollFollowupFlow(
      supabaseComContato(consent, categoria) as unknown as Parameters<typeof enrollFollowupFlow>[0],
      {
        organizationId: "org-1",
        pointerId: "p-1",
        contactId: "c-1",
        actorUserId: null,
        requestId: "req-1",
      },
    );
  }

  it("fluxo sem marcação vale Marketing e é recusado", async () => {
    const r = await inscrever({ marketing: RECUSA }, undefined);
    expect(r).toMatchObject({
      ok: false,
      code: "contact_opted_out_of_marketing",
      status: 422,
    });
  });

  it("fluxo marcado marketing é recusado", async () => {
    const r = await inscrever({ marketing: RECUSA }, "marketing");
    expect(r).toMatchObject({ ok: false, code: "contact_opted_out_of_marketing" });
  });

  it("recusa no formato da ficha ({ granted: false }) também é lida", async () => {
    const r = await inscrever({ marketing: { granted: false } }, "marketing");
    expect(r).toMatchObject({ ok: false, code: "contact_opted_out_of_marketing" });
  });
});

describe("#6433 — o envio de follow-up carrega a inscrição no metadata", () => {
  const base = {
    tenantId: "org",
    leadId: "lead",
    jobId: "job",
    seq: 1,
    conversationId: "conv",
    body: "Oi",
  };

  it("com inscrição: metadata.followup_enrollment_id vai para a mensagem", () => {
    const corpo = corpoDoEnvio(
      { ...base, agentOperation: undefined } as unknown as Parameters<typeof corpoDoEnvio>[0],
      "chave",
      undefined,
      "enroll-1",
    );
    expect(corpo.metadata).toMatchObject({
      idempotency_key: "chave",
      followup_enrollment_id: "enroll-1",
    });
  });

  it("sem inscrição: metadata não ganha a chave", () => {
    const corpo = corpoDoEnvio(
      { ...base, agentOperation: undefined } as unknown as Parameters<typeof corpoDoEnvio>[0],
      "chave",
    );
    expect(corpo.metadata).not.toHaveProperty("followup_enrollment_id");
  });
});
