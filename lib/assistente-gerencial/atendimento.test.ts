import { describe, expect, it, vi } from "vitest";
import { rastrearAtendimento } from "./atendimento";

const conversa = {
  channel: "instagram",
  contacts: { is_personal: false },
  last_message_preview: "conteúdo privado",
};
function banco(...respostas: unknown[]) {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data: respostas.shift(), error: null })),
  };
  const from = vi.fn(() => q);
  return {
    q,
    from,
    consultar: (execucoes = true) =>
      rastrearAtendimento({ from } as never, "org", "conversa", execucoes),
  };
}
describe("rastreamento do atendimento pelo assistente interno", () => {
  it.each([
    [false, false, false, true, "somente_esta_conversa"],
    [true, false, false, true, "todas_as_conversas_do_contato"],
    [true, true, false, false, null],
    [false, false, true, false, null],
  ] as const)(
    "informa o alcance real da devolução e respeita paradas permanentes",
    async (force_human, ai_opt_out, is_blocked, disponivel, alcance) => {
      const db = banco(
        {
          ...conversa,
          status: "open",
          bot_silenced_until: "infinity",
          contacts: { is_personal: false, force_human, ai_opt_out, is_blocked },
        },
        null,
        null,
      );
      expect(await db.consultar()).toMatchObject({
        devolucao_disponivel: disponivel,
        alcance_da_devolucao: alcance,
      });
    },
  );
  it.each([
    null,
    { contacts: { is_personal: true, personal_owner_user_id: "pessoa" } },
    { contacts: { is_personal: true, personal_owner_user_id: "outra" } },
  ])("encerra antes dos eventos se o contato é pessoal ou invisível", async (linha) => {
    const db = banco(linha);
    expect(await db.consultar()).toEqual({ estado: "conversa_indisponivel" });
    expect(db.from).toHaveBeenCalledTimes(1);
  });
  it("exige acesso às execuções e não consulta texto de mensagens", async () => {
    const db = banco(conversa, null, { id: "m1", sent_at: "ontem" });
    expect(await db.consultar(false)).toMatchObject({ estado: "execucao_com_acesso_restrito" });
    expect(db.from).not.toHaveBeenCalledWith("ai_agent_runs");
  });
  it("segue a entrada até o recibo que pertence à mesma execução", async () => {
    const db = banco(
      conversa,
      null,
      { id: "m1", sent_at: "entrada" },
      { status: "completed", outbound_message_id: "m2" },
      {
        status: "failed",
        delivered_at: null,
        error_code: "pre_go_live",
        error_message: "conteúdo privado",
      },
    );
    const leitura = await db.consultar();
    expect(leitura).toMatchObject({
      estado: "saida_localizada",
      saida: "failed",
      orientacao_da_falha: "Envio automático bloqueado pelo modo de teste do canal.",
      entrega_registrada_em: null,
    });
    expect(JSON.stringify(leitura)).not.toContain("conteúdo privado");
    expect(db.q.eq).toHaveBeenCalledWith("inbound_message_id", "m1");
    expect(db.q.eq).toHaveBeenCalledWith("id", "m2");
    expect(db.q.eq.mock.calls.filter(([campo]) => campo === "organization_id")).toHaveLength(5);
  });
  it("não atribui a falha ao canal quando falta execução", async () => {
    const db = banco(conversa, null, { id: "m1" }, null);
    expect(await db.consultar()).toMatchObject({ estado: "sem_execucao_vinculada_a_entrada" });
    expect(db.from).toHaveBeenCalledTimes(4);
  });
});
