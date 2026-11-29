import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const layout = readFileSync("app/app/layout.tsx", "utf8");
const janela = readFileSync("components/assistente-gerencial/AssistenteFlutuante.tsx", "utf8");
const conversa = readFileSync("app/api/v1/assistente-gerencial/conversa/route.ts", "utf8");

describe("assistente contextual na casca do aplicativo", () => {
  it("desce papel e organização resolvidos no servidor para a casca", () => {
    expect(layout).toContain(
      'podeGerenciar={Boolean(activeOrg?.capacidades_ligadas?.includes("assistente_do_crm") && roleAtLeast(activeOrg.role, "manager"))}',
    );
    expect(layout).toContain("organizacaoId={activeOrg?.orgId ?? null}");
  });

  it("separa o launcher global da identidade do Studio visual", () => {
    expect(janela).toContain('t("Abrir Assistente do CRM")');
    expect(janela).toContain('t("Fechar Assistente do CRM")');
    expect(janela).toContain('t("Assistente do CRM")');
  });

  it("revalida o diagnóstico com a organização produzida pelo guard", () => {
    expect(conversa).toContain('requireRole("manager"');
    expect(conversa).toContain("contexto: contextoDaTelaRecebidoSchema.optional()");
    expect(conversa).toContain("diagnosticarTela(db, authz.org.orgId, tela)");
    expect(conversa).not.toContain("parsed.data.organization_id");
  });
});
