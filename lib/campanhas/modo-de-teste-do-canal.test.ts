/**
 * A CONTAGEM QUE A TELA MOSTRA ANTES DE "INICIAR ENVIO" (#5386, saída 2).
 *
 * O que se prova aqui é a conta, não o desenho: com o número em modo de teste,
 * `vao_falhar` tem o tamanho da fila MENOS os testadores; sem o modo de teste,
 * não há aviso. A sabotagem correspondente é desligar a consulta do modo
 * (`preGoLiveAtivo`) dentro de `avisoDoModoDeTesteDoCanal`: o primeiro teste
 * passa a receber `null` e reprova.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { avisoDoModoDeTesteDoCanal } from "./modo-de-teste-do-canal";

type Linha = { recipient_address: string | null; contacts: { social_identity: string | null } | null };

const PRE_GO_LIVE = { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: ["+5511999998888"] };

/** Um PostgREST de mentira: só as duas consultas que a função faz. */
function banco(dados: { canal?: { metadata: unknown } | null; linhas?: Linha[]; erro?: boolean }) {
  return {
    from(tabela: string) {
      if (tabela === "channel_sessions") {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: dados.canal ?? null, error: null }),
        };
        return q;
      }
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
        range: async (de: number, ate: number) =>
          dados.erro
            ? { data: null, error: { message: "sem banco" } }
            : { data: (dados.linhas ?? []).slice(de, ate + 1), error: null },
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const entrada = { organizationId: "org-1", channelSessionId: "sessao-1", campaignId: "campanha-1" };

function fila(quantos: number, testadores: number): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    recipient_address: i < testadores ? "+5511999998888" : `+551198888${String(1000 + i)}`,
    contacts: { social_identity: null },
  }));
}

describe("aviso do modo de teste antes do envio", () => {
  it("conta quem a trava vai recusar: a fila menos os testadores", async () => {
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(3, 1) }), entrada);
    expect(r).toEqual({ vao_falhar: 2 });
  });

  it("atravessa a página de 1.000 do PostgREST — a conta é da fila inteira, não da primeira página", async () => {
    const r = await avisoDoModoDeTesteDoCanal(
      banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(1200, 200) }),
      entrada,
    );
    expect(r).toEqual({ vao_falhar: 1000 });
  });

  it("sem o modo de teste no canal, não há aviso", async () => {
    const r = await avisoDoModoDeTesteDoCanal(
      banco({ canal: { metadata: { ai_gate: "allowlist", ai_gate_mode: "aberto" } }, linhas: fila(5, 0) }),
      entrada,
    );
    expect(r).toBeNull();
  });

  it("fila toda dentro da lista de teste: nada a avisar", async () => {
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(4, 4) }), entrada);
    expect(r).toBeNull();
  });

  it("o testador social (Instagram) também conta como quem recebe", async () => {
    const meta = { ...PRE_GO_LIVE, ai_test_social_identities: ["instagram:" + "a".repeat(24) + ":fulano"] };
    const linhas: Linha[] = [
      { recipient_address: null, contacts: { social_identity: "instagram:" + "a".repeat(24) + ":fulano" } },
      { recipient_address: "+5511977776666", contacts: { social_identity: null } },
    ];
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: meta }, linhas }), entrada);
    expect(r).toEqual({ vao_falhar: 1 });
  });

  it("canal inexistente, e-mail (sem sessão) ou leitura com erro: sem aviso, e sem derrubar a tela", async () => {
    expect(
      await avisoDoModoDeTesteDoCanal(banco({ canal: null, linhas: fila(2, 0) }), entrada),
    ).toBeNull();
    expect(
      await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(2, 0) }), {
        ...entrada,
        channelSessionId: null,
      }),
    ).toBeNull();
    expect(
      await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, erro: true }), entrada),
    ).toBeNull();
  });
});
