import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { readSupportContext } from "@/lib/impersonate/support";
import { CHAVE_ATIVACAO, lerPoliticaAssistente } from "@/lib/instalacao/politica-assistente";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { createAdminClient } from "@/lib/supabase/admin";
import { bancoDeDuasEmpresas } from "@/tests/helpers/postgrest-de-duas-empresas";
import { salvarAtivacaoAssistente } from "./ativacaoAssistente";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({ escritaDeAdminOuRecusa: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ readSupportContext: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const todas = { anterior: "individual", politica: "todas" } as const;
function preparar(estado = "ativo") {
  const banco = bancoDeDuasEmpresas({
    modulos_instalados: [{ modulo: "studio", estado }],
    organizations: [
      { id: "a", settings: { assistente_do_crm: { enabled: true } } },
      { id: "b", settings: { assistente_do_crm: { enabled: false } } },
    ],
  });
  vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
  return banco;
}

describe("ativação do assistente pelo administrador da instalação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(escritaDeAdminOuRecusa).mockResolvedValue({
      ok: true,
      ctx: { user: { id: "admin" } },
    } as never);
    vi.mocked(readSupportContext).mockResolvedValue(null);
  });

  it("alcança empresas criadas depois e recupera as escolhas anteriores sem gravar nas empresas", async () => {
    const banco = preparar();
    const acesso = () => Promise.all(["a", "b", "nova", "ausente"].map(assistenteHabilitado));
    expect(await acesso()).toEqual([true, false, false, false]);
    expect(await salvarAtivacaoAssistente(todas)).toEqual({ ok: true, politica: "todas" });
    banco.semear("organizations", [{ id: "nova", settings: {} }]);
    expect(await acesso()).toEqual([true, true, true, false]);
    expect(await salvarAtivacaoAssistente(todas)).toMatchObject({ ok: true });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(
      await salvarAtivacaoAssistente({ anterior: "individual", politica: "desligado" }),
    ).toEqual({ ok: false, error: "conflito" });
    expect(
      await salvarAtivacaoAssistente({ anterior: "todas", politica: "desligado" }),
    ).toMatchObject({ ok: true });
    expect(await acesso()).toEqual([false, false, false, false]);
    expect(
      await salvarAtivacaoAssistente({ anterior: "desligado", politica: "individual" }),
    ).toMatchObject({ ok: true });
    expect(await acesso()).toEqual([true, false, false, false]);
    expect(audit).toHaveBeenCalledTimes(3);
    expect(banco.escritas().map((e) => e.tabela)).toEqual(Array(3).fill("platform_config"));
    expect(banco.linhas("platform_config")).toMatchObject([
      { chave: CHAVE_ATIVACAO, valor: "individual" },
    ]);
  });

  it("recusa suporte, acesso restrito, campos extras e módulo suspenso", async () => {
    const banco = preparar("suspenso");
    vi.mocked(escritaDeAdminOuRecusa).mockResolvedValueOnce({
      ok: false,
      error: "forbidden_scope",
    });
    expect(await salvarAtivacaoAssistente(todas)).toMatchObject({ error: "forbidden_scope" });
    vi.mocked(readSupportContext).mockResolvedValueOnce({} as never);
    expect(await salvarAtivacaoAssistente(todas)).toMatchObject({ error: "forbidden_scope" });
    expect(await salvarAtivacaoAssistente({ ...todas, ...{ organization_id: "a" } })).toMatchObject(
      { error: "falha" },
    );
    expect(await salvarAtivacaoAssistente(todas)).toMatchObject({ error: "conflito" });
    banco.semear("platform_config", [{ chave: CHAVE_ATIVACAO, valor: "todas" }]);
    expect(await assistenteHabilitado("a")).toBe(false);
    expect(banco.escritas()).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("não habilita nem sobrescreve uma política ilegível", async () => {
    const banco = preparar();
    banco.semear("platform_config", [{ chave: CHAVE_ATIVACAO, valor: "outra" }]);
    expect(await assistenteHabilitado("a")).toBe(false);
    expect(await salvarAtivacaoAssistente(todas)).toMatchObject({ error: "falha" });
    expect(banco.escritas()).toHaveLength(0);
    expect(
      await lerPoliticaAssistente({
        from: () => {
          throw Error("rede");
        },
      } as never),
    ).toBeNull();
  });
});
