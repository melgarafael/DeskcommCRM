import { describe, expect, it } from "vitest";

import { ehPalavraDeOptOutIsolada } from "@/lib/opt-out/deteccao";
import {
  CATEGORIA_PADRAO_DO_FLUXO,
  decidirSaida,
  textoDaConfirmacaoDeOfertas,
} from "@/lib/opt-out/saida-de-marketing";
import { corpoDoEnvio } from "@/lib/agent-engine/edge/crm/send-message";
import { enrollFollowupFlow } from "@/lib/followup/enroll";

describe("#6433 — «não quer ofertas»: a régua da saída", () => {
  it("palavra isolada em Marketing (explícita ou sem marcação) aplica «não quer ofertas»", () => {
    expect(CATEGORIA_PADRAO_DO_FLUXO).toBe("marketing");
    expect(decidirSaida({ texto: "SAIR", categoria: "marketing" })).toBe("nao_quer_ofertas");
    expect(decidirSaida({ texto: "PARAR!", categoria: "marketing" })).toBe("nao_quer_ofertas");
    expect(decidirSaida({ texto: "stop", categoria: null })).toBe("nao_quer_ofertas");
    expect(decidirSaida({ texto: " SAIR ", categoria: undefined })).toBe("nao_quer_ofertas");
  });

  it("palavra isolada em fluxo de Serviço mantém o bloqueio total de hoje", () => {
    expect(decidirSaida({ texto: "SAIR", categoria: "servico" })).toBe("bloqueio_total");
    expect(decidirSaida({ texto: "PARAR", categoria: "servico" })).toBe("bloqueio_total");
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

  it("confirmação sai em português e em espanhol pelo dicionário", () => {
    const pt = textoDaConfirmacaoDeOfertas("pt-BR");
    const es = textoDaConfirmacaoDeOfertas("es");
    expect(pt).toContain("ofertas");
    expect(es).toContain("ofertas");
    expect(es).not.toBe(pt);
    expect(es).toMatch(/ya no vas a recibir/);
  });
});

describe("#6433 — inscrição de fluxo de Marketing é recusada para quem disse «não quer ofertas»", () => {
  function supabaseComContato(naoQuerOfertas: boolean, categoria?: string) {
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
          return { select: () => consulta({ id: "c-1", nao_quer_ofertas: naoQuerOfertas }) };
        }
        throw new Error(`tabela inesperada: ${tabela}`);
      },
    };
  }

  it("fluxo sem marcação vale Marketing e é recusado", async () => {
    const r = await enrollFollowupFlow(
      supabaseComContato(true, undefined) as unknown as Parameters<typeof enrollFollowupFlow>[0],
      {
        organizationId: "org-1",
        pointerId: "p-1",
        contactId: "c-1",
        actorUserId: null,
        requestId: "req-1",
      },
    );
    expect(r).toMatchObject({
      ok: false,
      code: "contact_opted_out_of_marketing",
      status: 422,
    });
  });

  it("fluxo marcado marketing é recusado", async () => {
    const r = await enrollFollowupFlow(
      supabaseComContato(true, "marketing") as unknown as Parameters<typeof enrollFollowupFlow>[0],
      {
        organizationId: "org-1",
        pointerId: "p-1",
        contactId: "c-1",
        actorUserId: null,
        requestId: "req-1",
      },
    );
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
