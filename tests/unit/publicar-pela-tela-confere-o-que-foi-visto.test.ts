/**
 * PELA TELA, SÓ SE PUBLICA O RASCUNHO QUE A CAIXA MOSTROU.
 *
 * A ação de publicar da tela (`publishAgentAction`) recebe a impressão do
 * rascunho que a página carregou e a caixa mostrou. Aqui ela roda de verdade,
 * com a `publicarVersao` de verdade por baixo — só a função de banco que
 * publica é dublê, para dizer se foi chamada:
 *
 *   - sem impressão, ou com uma que não tem a forma certa: recusa antes de ler
 *     qualquer coisa (nenhum caminho da tela publica sem conferir);
 *   - a linha de agora dá a mesma impressão: publica;
 *   - a linha foi regravada (por outra aba, outra pessoa, um aplicativo
 *     conectado): `rascunho_mudou`, e nada é publicado;
 *   - a linha é lida na organização da SESSÃO.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";
const VERSAO = "55555555-5555-4555-8555-555555555555";

const h = vi.hoisted(() => ({ publicar: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: vi.fn(async () => false),
  loadAuthUser: vi.fn(async () => ({ id: "pessoa-1" })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "Org", role: "admin" })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/agents/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/agents/publish")>()),
  publishAgentVersion: h.publicar,
}));

import { publishAgentAction } from "@/app/app/ai/agents/[id]/_actions";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import type { LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";
import { createAdminClient } from "@/lib/supabase/admin";

const VISTA = {
  id: VERSAO,
  agent_id: AGENTE,
  organization_id: ORG,
  status: "draft",
  version_number: 2,
  system_prompt: "Atenda com calma.",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  credential_id: "cred-1",
  tool_ids: [],
  pipeline_ids: ["funil-1"],
  knowledge_source_ids: ["material-1"],
} as unknown as LinhaDaVersao;

/** A linha que o banco tem AGORA, e os filtros com que ela foi lida. */
function banco(linhaDeAgora: unknown) {
  const filtros: Array<[string, unknown]> = [];
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (coluna: string, valor: unknown) => (filtros.push([coluna, valor]), q);
  q.maybeSingle = async () => ({ data: linhaDeAgora, error: null });
  // O registro em `event_log`, depois de publicar.
  q.insert = () => Promise.resolve({ error: null });
  const admin = { from: vi.fn(() => q) };
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  return { admin, filtros };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.publicar.mockResolvedValue({
    ok: true,
    agent_id: AGENTE,
    version_id: VERSAO,
    previous_version_id: null,
    published_at: "2026-12-23T12:00:00.000Z",
  });
});

describe("publishAgentAction — publica-se o que foi visto", () => {
  it.each([
    ["sem impressão", undefined],
    ["vazia", ""],
    ["que não é uma impressão", "qualquer-coisa"],
  ])("impressão %s: recusa antes de ler qualquer coisa", async (_nome, impressao) => {
    banco(VISTA);

    const r = await publishAgentAction(AGENTE, VERSAO, impressao as string);

    expect(r).toEqual({ ok: false, error: "invalid_request" });
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(h.publicar).not.toHaveBeenCalled();
  });

  it("o rascunho de agora é o que a caixa mostrou: publica, lendo a linha na organização da sessão", async () => {
    const { filtros } = banco(VISTA);

    const r = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(VISTA));

    expect(r).toEqual({ ok: true, data: { version_id: VERSAO, previous_version_id: null } });
    expect(h.publicar).toHaveBeenCalledOnce();
    expect(filtros).toEqual(expect.arrayContaining([["id", VERSAO], ["organization_id", ORG]]));
  });

  it.each([
    ["o texto", { system_prompt: "Atenda com pressa." }],
    ["os materiais", { knowledge_source_ids: ["material-1", "material-2"] }],
    ["os funis", { pipeline_ids: [] }],
  ])("%s do rascunho mudou depois de a caixa abrir: `rascunho_mudou`, e nada é publicado", async (_nome, mudanca) => {
    banco({ ...VISTA, ...mudanca });

    const r = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(VISTA));

    expect(r).toEqual({ ok: false, error: "rascunho_mudou" });
    expect(h.publicar, "publicou o que ninguém viu").not.toHaveBeenCalled();
  });
});
