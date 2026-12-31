import { describe, expect, it } from "vitest";
import { identidadeDaFronteira, type CurrentServiceBoundary } from "./fronteira";

/**
 * A coluna `ai_reply_drafts.service_boundary` guarda a IDENTIDADE, não o estado.
 *
 * `readCurrentServiceBoundary` devolve `status` e `demanda_fechada_em` junto, e
 * comparar o objeto inteiro com a coluna nunca casava — medido no #6095: o
 * feedback do "Rejeitar" era gravado e a consulta dos últimos feedbacks
 * devolvia zero linhas, então a sugestão seguinte saía sem ele.
 */
const lida: CurrentServiceBoundary = {
  organization_id: "8a1e0f8e-0000-4000-8000-000000000001",
  contact_id: "8a1e0f8e-0000-4000-8000-000000000002",
  conversation_id: "8a1e0f8e-0000-4000-8000-000000000003",
  service_revision: 3,
  demanda_id: "8a1e0f8e-0000-4000-8000-000000000004",
  demanda_revision: 2,
  status: "open",
  demanda_fechada_em: null,
};

describe("identidadeDaFronteira", () => {
  it("devolve as seis chaves gravadas em jsonb, sem o estado da leitura", () => {
    const identidade = identidadeDaFronteira(lida);
    expect(Object.keys(identidade).sort()).toEqual([
      "contact_id",
      "conversation_id",
      "demanda_id",
      "demanda_revision",
      "organization_id",
      "service_revision",
    ]);
    expect(identidade).not.toHaveProperty("status");
    expect(identidade).not.toHaveProperty("demanda_fechada_em");
  });

  it("preserva a identidade campo a campo (o que decide 'é o mesmo atendimento')", () => {
    expect(identidadeDaFronteira(lida)).toEqual({
      organization_id: lida.organization_id,
      contact_id: lida.contact_id,
      conversation_id: lida.conversation_id,
      service_revision: lida.service_revision,
      demanda_id: lida.demanda_id,
      demanda_revision: lida.demanda_revision,
    });
  });
});
