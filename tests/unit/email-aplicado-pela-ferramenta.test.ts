import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PropostaDeDado from "@/lib/contacts/proposta-de-dado";

/**
 * O E-MAIL DE FICHA VAZIA VISTO PELA FERRAMENTA.
 *
 * `proporDadoDoContato` devolve `aplicado_automaticamente` em duas variantes: a
 * do telefone (`telefone`) e a do e-mail (`email`). Quem lê esse desfecho tem de
 * (a) auditar a escrita com o valor certo e SEM o trecho do cliente, e (b) dizer
 * ao modelo QUAL dado entrou — um modelo que ouve "o número foi gravado" depois
 * de anotar um e-mail responde ao cliente o que não aconteceu.
 *
 * A segunda porta (`crm_update_contact` sem a permissão de editar cadastro)
 * chama a mesma função: a escrita automática que sair por ali também audita.
 *
 * SABOTAGEM: trocar `"email" in r ? r.email : r.telefone` por `r.telefone` no
 * metadata de `contact.field_auto_applied` — o primeiro caso cai (new_value
 * indefinido); tirar o `audit` do laço de `crm_update_contact` — o terceiro cai.
 */

const { audit, proporDadoDoContato } = vi.hoisted(() => ({
  audit: vi.fn(async (_entrada: unknown) => undefined),
  proporDadoDoContato: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit }));
vi.mock("@/lib/contacts/proposta-de-dado", async (original) => ({
  ...(await original<typeof PropostaDeDado>()),
  proporDadoDoContato,
}));

const { crmProposeContactField, crmUpdateContact } = await import("@/lib/mcp/tools/contacts");

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "33333333-3333-4333-8333-333333333333";

const ctx = {
  organizationId: ORG,
  role: "agent",
  actor: { type: "ai_agent", id: "run-1", agent_id: null, role: "agent" },
  apiTokenId: "tok",
  requestId: "req-1",
  supabase: {} as never,
} as never;

type EntradaDeAudit = { action: string; resourceId: string; metadata: Record<string, unknown> };
const auditorias = () => audit.mock.calls.map((c) => c[0] as EntradaDeAudit);

beforeEach(() => {
  audit.mockClear();
  proporDadoDoContato.mockReset();
});

describe("crm_propose_contact_field: e-mail aplicado sozinho", () => {
  it("audita com o e-mail gravado, sem o trecho, e o retorno fala de E-MAIL", async () => {
    proporDadoDoContato.mockResolvedValue({
      criada: false,
      motivo: "aplicado_automaticamente",
      email: "ana@exemplo.com",
    });

    const saida = (await crmProposeContactField.handler(
      {
        contact_id: CONTATO,
        campo: "email",
        valor: "Ana@Exemplo.com",
        trecho: "meu e-mail é Ana@Exemplo.com, e estou com dor de dente",
      },
      ctx,
    )) as Record<string, unknown>;

    // O trecho ainda chega a quem grava a linha da timeline.
    expect(proporDadoDoContato.mock.calls[0]?.[1]).toMatchObject({
      campo: "email",
      trecho: "meu e-mail é Ana@Exemplo.com, e estou com dor de dente",
    });

    expect(audit).toHaveBeenCalledTimes(1);
    const entrada = auditorias()[0]!;
    expect(entrada.action).toBe("contact.field_auto_applied");
    expect(entrada.resourceId).toBe(CONTATO);
    expect(entrada.metadata).toMatchObject({
      campo: "email",
      old_value: null,
      new_value: "ana@exemplo.com",
      automatico: true,
    });
    expect(Object.keys(entrada.metadata)).not.toContain("trecho");

    expect(saida).toMatchObject({
      proposta_criada: false,
      motivo: "aplicado_automaticamente",
      email: "ana@exemplo.com",
    });
    expect(saida).not.toHaveProperty("telefone");
    const mensagem = String(saida.mensagem);
    expect(mensagem).toContain("SEM e-mail");
    expect(mensagem).toContain("GRAVADO");
    expect(mensagem).toContain("ana@exemplo.com");
    expect(mensagem).not.toMatch(/telefone|número/i);
  });

  it("o desfecho do telefone continua exatamente como era", async () => {
    proporDadoDoContato.mockResolvedValue({
      criada: false,
      motivo: "aplicado_automaticamente",
      telefone: "+5511999998888",
    });

    const saida = (await crmProposeContactField.handler(
      { contact_id: CONTATO, campo: "phone_number", valor: "(11) 99999-8888" },
      ctx,
    )) as Record<string, unknown>;

    expect(auditorias()[0]?.metadata).toMatchObject({ campo: "phone_number", new_value: "+5511999998888" });
    expect(saida).toMatchObject({ motivo: "aplicado_automaticamente", telefone: "+5511999998888" });
    expect(saida).not.toHaveProperty("email");
    expect(String(saida.mensagem)).toContain("SEM telefone");
  });
});

describe("crm_update_contact sem a permissão de editar cadastro", () => {
  it("o dado de ficha vazia gravado por esta porta também é auditado", async () => {
    proporDadoDoContato.mockImplementation(async (_db: unknown, dados: { campo: string }) =>
      dados.campo === "email"
        ? { criada: false, motivo: "aplicado_automaticamente", email: "ana@exemplo.com" }
        : dados.campo === "phone_number"
          ? { criada: false, motivo: "aplicado_automaticamente", telefone: "+5511999998888" }
          : { criada: true, id: "proposta-1", valorAnterior: null },
    );

    const saida = (await crmUpdateContact.handler(
      { contact_id: CONTATO, name: "Ana Souza", email: "ana@exemplo.com", phone_number: "+5511999998888" },
      ctx,
    )) as { atualizado: boolean; propostas: Array<{ campo: string; criada: boolean; motivo: string }> };

    expect(saida.atualizado).toBe(false);
    expect(saida.propostas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campo: "name", criada: true }),
        { campo: "email", criada: false, motivo: "aplicado_automaticamente" },
        { campo: "phone_number", criada: false, motivo: "aplicado_automaticamente" },
      ]),
    );

    const aplicadas = auditorias().filter((a) => a.action === "contact.field_auto_applied");
    expect(aplicadas.map((a) => a.metadata)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campo: "email", old_value: null, new_value: "ana@exemplo.com", automatico: true }),
        expect.objectContaining({ campo: "phone_number", old_value: null, new_value: "+5511999998888", automatico: true }),
      ]),
    );
    expect(aplicadas).toHaveLength(2);
    // A proposta do nome segue com a auditoria de proposta, não de escrita.
    expect(auditorias().filter((a) => a.action === "contact.field_proposed")).toHaveLength(1);
  });

  it("recusa comum (proposta já pendente) não gera auditoria de escrita", async () => {
    proporDadoDoContato.mockResolvedValue({ criada: false, motivo: "ja_existe_proposta" });

    await crmUpdateContact.handler({ contact_id: CONTATO, email: "ana@exemplo.com" }, ctx);

    expect(auditorias().filter((a) => a.action === "contact.field_auto_applied")).toHaveLength(0);
  });
});
