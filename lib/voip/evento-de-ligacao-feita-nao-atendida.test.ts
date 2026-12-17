// @vitest-environment node
/**
 * A publicação de `voice_call.outbound_unanswered` no `event_log`.
 *
 * O que se mede: a linha gravada (tipo, entidade, payload sem telefone), a
 * segunda linha do mesmo `call_id` lida como "já publicado" (o índice único da
 * migration 9750 responde `23505`) e a falha de banco que NÃO lança.
 *
 * Que o índice de fato recuse a segunda linha é do Postgres; aqui o dublê
 * responde o que o banco responde, e o que se vigia é a leitura da resposta.
 *
 * SABOTAGEM: trocar `error.code === VIOLACAO_DE_UNICIDADE` por `false` deixa o
 * caso da repetição vermelho (o aviso repetido viraria "falhou" e a rota
 * responderia 500 a quem só tentou de novo).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { publicarLigacaoFeitaNaoAtendida } from "./evento-de-ligacao-feita-nao-atendida";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const LIGACAO = {
  organizationId: ORG,
  contactId: CONTATO,
  callId: "chamada-externa-42",
  endedAt: "2026-12-17T14:05:00Z",
};

type Erro = { code?: string; message: string } | null;

function bancoQueResponde(erro: Erro): { admin: SupabaseClient; gravadas: Record<string, unknown>[] } {
  const gravadas: Record<string, unknown>[] = [];
  const admin = {
    from: (tabela: string) => {
      expect(tabela).toBe("event_log");
      return {
        insert: async (linha: Record<string, unknown>) => {
          gravadas.push(linha);
          return { error: erro };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { admin, gravadas };
}

describe("publicarLigacaoFeitaNaoAtendida", () => {
  it("grava o evento do contato, pendente, com o call_id e sem telefone", async () => {
    const { admin, gravadas } = bancoQueResponde(null);

    await expect(publicarLigacaoFeitaNaoAtendida(admin, LIGACAO)).resolves.toBe("publicado");

    expect(gravadas).toEqual([
      {
        organization_id: ORG,
        event_type: "voice_call.outbound_unanswered",
        entity_kind: "contact",
        entity_id: CONTATO,
        payload: {
          contact_id: CONTATO,
          call_id: "chamada-externa-42",
          end_reason: "no_answer",
          ended_at: "2026-12-17T14:05:00Z",
        },
      },
    ]);
    // Sem `status`: o default `pending` é o que o motor de automação enxerga.
    expect(gravadas[0]).not.toHaveProperty("status");
  });

  it("⭐ o mesmo call_id de novo (23505 do índice único) é 'já publicado', não falha", async () => {
    const { admin } = bancoQueResponde({ code: "23505", message: "duplicate key value" });
    await expect(publicarLigacaoFeitaNaoAtendida(admin, LIGACAO)).resolves.toBe("ja_publicado");
  });

  it("outro erro de banco é 'falhou'", async () => {
    const { admin } = bancoQueResponde({ code: "42501", message: "permission denied" });
    await expect(publicarLigacaoFeitaNaoAtendida(admin, LIGACAO)).resolves.toBe("falhou");
  });

  it("nunca lança, nem quando o cliente explode", async () => {
    const admin = {
      from: () => {
        throw new Error("sem conexão");
      },
    } as unknown as SupabaseClient;
    await expect(publicarLigacaoFeitaNaoAtendida(admin, LIGACAO)).resolves.toBe("falhou");
  });
});
