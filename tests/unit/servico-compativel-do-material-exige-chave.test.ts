/**
 * O SERVIÇO COMPATÍVEL COM OPENAI NO MATERIAL EXIGE A CHAVE (#6883).
 *
 * Nos pontos de embedding, o endereço do serviço mora na credencial `custom`.
 * Gravar a escolha SEM credencial deixava a tela anunciando o serviço
 * compatível enquanto o motor seguia na escada — a chave automática que a
 * pessoa quis deixar de usar. A porta de escrita recusa, como já recusava a
 * transcrição sem endereço (#4713).
 *
 * E o estado que a porta de escrita não impede — a chave apagada ou que deixou
 * de passar na validação depois da escolha — aparece no cartão: o motor não
 * manda o material a outro provedor (`lib/ai/embeddings/chave.test.ts`), e a
 * tela diz por que o material parou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/pontos/provedores-oferecidos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  provedorDesligadoNaInstalacao: async () => false,
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const CRED_ID = "33333333-3333-4333-8333-333333333333";

let gravado: Record<string, unknown> | null = null;
/** O que as leituras em lista devolvem (o GET), por tabela. */
let listas: Record<string, unknown[]> = {};

const resolverChave = vi.hoisted(() => vi.fn());
const familiaDaBase = vi.hoisted(() => vi.fn());
const escolheuServico = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/embeddings/chave", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolverChaveDeEmbedding: resolverChave,
  familiaDaBase,
  pontoEscolheuServicoCompativel: escolheuServico,
}));

function banco() {
  return {
    from(tabela: string) {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        is: () => consulta,
        not: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
          Promise.resolve({ data: listas[tabela] ?? [], error: null }).then(ok, erro),
        upsert: (linha: Record<string, unknown>) => {
          gravado = linha;
          return consulta;
        },
        maybeSingle: async () => {
          if (tabela === "ai_provider_credentials") return { data: { id: CRED_ID, provider: "custom" }, error: null };
          if (tabela === "ai_purpose_bindings") return { data: { id: "b1", ...gravado }, error: null };
          return { data: null, error: null };
        },
      };
      return consulta;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => banco() }));

import { GET, PUT } from "@/app/api/v1/ai/providers/route";
import { AVISO_SERVICO_COMPATIVEL_SEM_CHAVE, BindingDeEmbeddingIlegivelError } from "@/lib/ai/embeddings/chave";
import { AVISO_DA_ESCOLHA_ILEGIVEL, montarEstadoDaChave } from "@/lib/ai/embeddings/estado";

function put(corpo: Record<string, unknown>) {
  return PUT(
    new NextRequest("http://localhost/api/v1/ai/providers", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  gravado = null;
  listas = {};
  resolverChave.mockReset();
  escolheuServico.mockReset();
  escolheuServico.mockResolvedValue(false);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "actor", idioma: "pt-BR" },
    org: { orgId: ORG_ID, role: "admin" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
});

describe("PUT /api/v1/ai/providers — serviço compatível nos pontos de embedding", () => {
  for (const purpose of ["embedding_indexar", "embedding_consultar"]) {
    it(`${purpose}: sem chave, recusa com escolha_incompleta e não grava`, async () => {
      const res = await put({ purpose, provider: "custom", model_id: "text-embedding-3-small", credential_id: null });
      expect(res.status).toBe(422);
      const json = (await res.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("escolha_incompleta");
      expect(json.error.message).toContain("Credenciais");
      expect(gravado, "a escolha incompleta chegou ao banco").toBeNull();
    });

    it(`${purpose}: com a chave personalizada, grava a escolha (controle)`, async () => {
      const res = await put({ purpose, provider: "custom", model_id: "text-embedding-3-small", credential_id: CRED_ID });
      expect(res.status).toBe(200);
      expect(gravado).toMatchObject({ purpose, provider: "custom", credential_id: CRED_ID });
    });
  }

  it("'Automático' segue gravando sem chave — a guarda é só do serviço compatível", async () => {
    const res = await put({ purpose: "embedding_indexar", provider: "openai", model_id: "text-embedding-3-small" });
    expect(res.status).toBe(200);
    expect(gravado).toMatchObject({ provider: "openai", credential_id: null });
  });
});

describe("GET /api/v1/ai/providers — o cartão diz quando o serviço compatível está parado", () => {
  const ligacao = (purpose: string, provider: string) => ({
    purpose,
    provider,
    credential_id: null,
    model_id: "text-embedding-3-small",
    base_url: null,
    languages: null,
    is_enabled: true,
  });

  async function avisosDe(ponto: string): Promise<string[]> {
    const res = await GET();
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { pontos: { id: string; avisos: string[] }[] } };
    const achado = data.pontos.find((p) => p.id === ponto);
    expect(achado, `${ponto} sumiu do painel`).toBeDefined();
    return achado!.avisos;
  }

  it("serviço compatível escolhido e o motor sem chave para ele: os dois cartões avisam", async () => {
    listas.ai_purpose_bindings = [ligacao("embedding_indexar", "custom"), ligacao("embedding_consultar", "custom")];
    resolverChave.mockResolvedValue(null);
    expect(await avisosDe("embedding_indexar")).toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
    expect(await avisosDe("embedding_consultar")).toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
  });

  it("com a chave utilizável, nada a avisar (controle)", async () => {
    listas.ai_purpose_bindings = [ligacao("embedding_indexar", "custom")];
    resolverChave.mockResolvedValue({ provedor: "custom", avisos: [] });
    expect(await avisosDe("embedding_indexar")).not.toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
  });

  it("a escolha do painel não pôde ser lida agora: a tela não afirma nada, e não cai", async () => {
    listas.ai_purpose_bindings = [ligacao("embedding_indexar", "custom")];
    resolverChave.mockRejectedValue(new BindingDeEmbeddingIlegivelError("org", "banco fora"));
    expect(await avisosDe("embedding_indexar")).not.toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
  });

  it("'Automático' sem chave nenhuma não é o serviço compatível parado", async () => {
    listas.ai_purpose_bindings = [ligacao("embedding_indexar", "openai")];
    resolverChave.mockResolvedValue(null);
    expect(await avisosDe("embedding_indexar")).not.toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
  });
});

describe("Conhecimento — o estado da chave com a escolha do painel ilegível", () => {
  it("não afirma chave, não diz que a chave sumiu nem oferece troca — e avisa", async () => {
    familiaDaBase.mockResolvedValue({ familia: "openai", origem: "indice" });
    resolverChave.mockRejectedValue(new BindingDeEmbeddingIlegivelError("org", "banco fora"));
    const estado = await montarEstadoDaChave(banco() as never, ORG_ID);
    expect(estado.pode_indexar).toBe(false);
    expect(estado.familia_sem_chave).toBeNull();
    expect(estado.pode_trocar_para).toBeNull();
    expect(estado.avisos).toContain(AVISO_DA_ESCOLHA_ILEGIVEL);
  });
});

describe("Conhecimento — o serviço compatível sem chave não empurra para outro provedor", () => {
  // A chave da outra família existe: é exatamente a troca que NÃO pode ser oferecida.
  const porFamilia = async (_org: string, _ponto: string, opcoes?: { familia?: string | null }) =>
    opcoes?.familia === "google" ? { provedor: "google", origem: "credencial_da_organizacao", avisos: [] } : null;

  it("diz o motivo do serviço compatível, sem 'a chave da OpenAI sumiu' e sem oferecer o Google", async () => {
    familiaDaBase.mockResolvedValue({ familia: "openai", origem: "indice" });
    resolverChave.mockImplementation(porFamilia);
    escolheuServico.mockResolvedValue(true);
    const estado = await montarEstadoDaChave(banco() as never, ORG_ID);
    expect(estado.servico_compativel_sem_chave).toBe(true);
    expect(estado.familia_sem_chave).toBeNull();
    expect(estado.pode_trocar_para).toBeNull();
    expect(estado.avisos).toContain(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE);
  });

  it("sem o serviço compatível escolhido, a chave sumida da família segue como antes (controle)", async () => {
    familiaDaBase.mockResolvedValue({ familia: "openai", origem: "indice" });
    resolverChave.mockImplementation(porFamilia);
    const estado = await montarEstadoDaChave(banco() as never, ORG_ID);
    expect(estado.servico_compativel_sem_chave).toBe(false);
    expect(estado.familia_sem_chave).toBe("openai");
    expect(estado.pode_trocar_para).toBe("google");
  });
});
