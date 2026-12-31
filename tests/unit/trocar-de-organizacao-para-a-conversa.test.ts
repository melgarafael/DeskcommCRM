/**
 * O LINK DO PUSH TROCA A EMPRESA — ou não mexe em nada (#5886).
 *
 * `/app/inbox?id=…` lê a conversa dentro da organização ativa. Quem atende duas
 * empresas e toca no push da segunda via "Conversa não encontrada ou fora do seu
 * acesso", que é a mensagem de quem NÃO pode ver a conversa — para alguém que
 * pode, só estava com a outra empresa selecionada.
 *
 * O que este arquivo mede, e por quê:
 *
 *   - MEMBRO: a ação troca o cookie `active_org` para a organização da conversa
 *     e pede a recarga — pelo mesmo `setActiveOrg` do seletor, com auditoria;
 *   - NÃO MEMBRO: não grava cookie nenhum e não recarrega. A resposta não
 *     distingue "não existe" de "é de uma empresa da qual você não participa"
 *     (nem nome nem id saem), então a mensagem de acesso continua verdadeira e
 *     nada é revelado sobre a conversa;
 *   - EMPRESA JÁ ATIVA: não recarrega (recarregar seria um laço sem conserto);
 *   - VÍNCULO REVOGADO: a leitura por RLS viu a conversa, mas a troca é
 *     recusada — e a tela continua na empresa de antes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  usuario: vi.fn(),
  /** O que cada tabela responde no `maybeSingle`. */
  linhas: {} as Record<string, { data: unknown; error: unknown }>,
  getCookie: vi.fn(),
  setCookie: vi.fn(),
  audit: vi.fn(),
  tabelasLidas: [] as string[],
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: h.usuario,
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/cookie-secure", () => ({ cookieSecure: () => false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: h.getCookie, set: h.setCookie }) }));
// O MESMO cliente do usuário serve as duas leituras: a conversa (RLS de
// `conversations`, que é quem decide se a pessoa veria a conversa) e o vínculo
// (`user_organizations`, dentro do `setActiveOrg`).
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => {
      h.tabelasLidas.push(tabela);
      const q: Record<string, unknown> = {};
      for (const metodo of ["select", "eq", "is", "not"]) q[metodo] = () => q;
      q.maybeSingle = async () => h.linhas[tabela] ?? { data: null, error: null };
      return q;
    },
  }),
}));

import { trocarDeOrganizacaoParaAConversa } from "@/app/actions/inbox/trocarDeOrganizacaoParaAConversa";

const CONVERSA = "b5886000-0000-4000-8000-000000000001";
const ORG_ATIVA = "b5886000-0000-4000-8000-000000000002";
const ORG_DA_CONVERSA = "b5886000-0000-4000-8000-000000000003";

beforeEach(() => {
  vi.clearAllMocks();
  h.usuario.mockResolvedValue({ id: "b5886000-0000-4000-8000-000000000004", is_platform_admin: false, organizations: [] });
  h.getCookie.mockReturnValue({ value: ORG_ATIVA });
  h.linhas = {
    conversations: { data: { organization_id: ORG_DA_CONVERSA }, error: null },
    user_organizations: { data: { organization_id: ORG_DA_CONVERSA }, error: null },
  };
  h.tabelasLidas.length = 0;
});

describe("trocarDeOrganizacaoParaAConversa", () => {
  it("conversa de outra empresa da qual a pessoa é membro: troca a empresa ativa e pede a recarga", async () => {
    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: true, motivo: "trocou" });
    expect(h.setCookie).toHaveBeenCalledWith("active_org", ORG_DA_CONVERSA, expect.objectContaining({
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    }));
    // A troca é auditada: é a única troca de empresa que ninguém clicou no
    // seletor, e a auditoria é do `setActiveOrg`, que já a grava.
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "organization.switched",
      organizationId: ORG_DA_CONVERSA,
    }));
  });

  it("conversa que a pessoa NÃO pode ver: nada troca, nada é gravado, a mensagem de acesso fica", async () => {
    h.linhas.conversations = { data: null, error: null };

    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: false, motivo: "fora_do_acesso" });
    expect(h.setCookie).not.toHaveBeenCalled();
    // Nem chega a perguntar vínculo: sem linha visível, a resposta é a mesma
    // para "não existe" e "é de outra empresa que não é sua".
    expect(h.tabelasLidas).toEqual(["conversations"]);
  });

  it("conversa da empresa que JÁ está ativa: não recarrega nem regrava o cookie", async () => {
    h.linhas.conversations = { data: { organization_id: ORG_ATIVA }, error: null };

    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: false, motivo: "ja_e_a_organizacao_ativa" });
    expect(h.setCookie).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("vínculo revogado ou não aceito: a troca é recusada e a empresa de antes continua", async () => {
    h.linhas.user_organizations = { data: null, error: null };

    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: false, motivo: "troca_recusada" });
    expect(h.setCookie).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("id que não é uuid não vira consulta", async () => {
    const resultado = await trocarDeOrganizacaoParaAConversa("undefined");

    expect(resultado).toEqual({ trocou: false, motivo: "id_invalido" });
    expect(h.tabelasLidas).toEqual([]);
    expect(h.setCookie).not.toHaveBeenCalled();
  });

  it("sem sessão não pergunta nada ao banco", async () => {
    h.usuario.mockResolvedValue(null);

    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: false, motivo: "sem_sessao" });
    expect(h.tabelasLidas).toEqual([]);
  });

  it("erro de leitura não vira troca de empresa", async () => {
    h.linhas.conversations = { data: null, error: { code: "42501" } };

    const resultado = await trocarDeOrganizacaoParaAConversa(CONVERSA);

    expect(resultado).toEqual({ trocou: false, motivo: "fora_do_acesso" });
    expect(h.setCookie).not.toHaveBeenCalled();
  });
});
