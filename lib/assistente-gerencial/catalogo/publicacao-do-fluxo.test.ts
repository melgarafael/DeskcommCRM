// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { requireRole } from "@/lib/auth/require-role";
import { POST } from "@/app/api/v1/ai/followup-flows/[id]/publish/route";
import { HEADER_VERSAO_RASCUNHO } from "@/lib/visual/versao-do-rascunho";
import { proporPublicacao, publicarRevisado, conferirPublicacao } from "./publicacao-do-fluxo";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/app/api/v1/ai/followup-flows/[id]/publish/route", () => ({ POST: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID(),
  data = "2026-12-14T12:00:00Z",
  pub = randomUUID();
const node = (type: string, config: unknown) => ({
  id: type,
  type,
  label: type,
  position: { x: 0, y: 0 },
  config,
});
const grafo = {
  nodes: [node("trigger", {}), node("end", { outcome: "exhausted" })],
  edges: [
    { id: "e", source: "trigger", target: "end", priority: 0, condition: { type: "always" } },
  ],
};
function tabela(dados: unknown) {
  const m = () => vi.fn().mockReturnThis();
  return {
    eq: m(),
    is: m(),
    select: m(),
    contains: m(),
    order: m(),
    limit: m(),
    gt: m(),
    maybeSingle: m(),
    throwOnError: vi.fn(async (): Promise<{ data: unknown }> => ({ data: dados })),
  };
}
function ambiente() {
  const f = {
    id,
    name: "Orçamento",
    updated_at: data,
    status: "draft",
    active_version_id: null,
    draft_graph: grafo,
    trigger_config: { kind: "manual" },
  };
  const r = { id: randomUUID(), name: "Entrada", updated_at: data };
  const t = {
    followup_flow_pointers: tabela([f]),
    automation_rules: tabela([r]),
    ai_agents: tabela([]),
    followup_flow_versions: tabela({ graph: grafo, created_at: data }),
  };
  const c = {
    org,
    usuario,
    requestId: "teste",
    db: { from: (nome: keyof typeof t) => t[nome] },
  } as unknown as ContextoPlano;
  const propor = () => proporPublicacao(c, "/app/agenda", { nome: f.name, ativar_regra: null });
  const passo = async () => {
    const p = (await propor()).dados.passos[0];
    if (p?.tipo !== "publicacao") throw Error("passo ausente");
    return p;
  };
  return { f, r, t, c, propor, passo };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
it("confere o escopo e apresenta os vínculos antes de chamar a publicação nativa", async () => {
  const { t, c, passo } = ambiente();
  const p = await passo();
  expect(p.regras).toMatchObject({ total: 1, nomes: ["Entrada"] });
  expect(p.agentes.total).toBe(0);
  expect(t.automation_rules.eq).toHaveBeenCalledWith("organization_id", org);
  expect(t.ai_agents.eq).toHaveBeenCalledWith("v.organization_id", org);
  expect(t.ai_agents.contains).toHaveBeenCalledWith("v.followup", {
    enabled: true,
    flow_pointer_ids: [id],
  });
  expect(POST).not.toHaveBeenCalled();
  vi.mocked(POST).mockResolvedValue(
    Response.json({
      data: { active_version_id: pub, avisos: [{ message: "Confira o horário." }] },
    }),
  );
  const antes = vi.fn();
  expect(await publicarRevisado(c, p, "http://localhost", antes)).toMatchObject({
    publicada: pub,
    avisos: ["Confira o horário."],
  });
  expect(antes).toHaveBeenCalledOnce();
  expect(vi.mocked(POST).mock.calls[0]![0].headers.get(HEADER_VERSAO_RASCUNHO)).toBe(data);
});
it.each(["regra", "agente", "rascunho", "permissão"])(
  "recusa a publicação se mudou %s desde a revisão",
  async (motivo) => {
    const { t, c, passo, f } = ambiente();
    const p = await passo();
    if (motivo === "regra") t.automation_rules.throwOnError.mockResolvedValue({ data: [] });
    if (motivo === "agente")
      t.ai_agents.throwOnError.mockResolvedValue({
        data: [{ id: pub, name: "Recepção", updated_at: data }],
      });
    if (motivo === "rascunho")
      t.followup_flow_pointers.throwOnError.mockResolvedValue({
        data: [{ ...f, updated_at: "2026-12-14T12:01:00Z" }],
      });
    if (motivo === "permissão") vi.mocked(requireRole).mockResolvedValue({ ok: false } as never);
    await expect(publicarRevisado(c, p, "http://localhost", vi.fn())).rejects.toThrow();
    expect(POST).not.toHaveBeenCalled();
  },
);
it("recupera o resultado pela versão ativa e pelo desenho exato sem publicar novamente", async () => {
  const { f, t, c, passo, propor } = ambiente();
  const p = await passo();
  t.followup_flow_pointers.throwOnError.mockResolvedValue({
    data: [{ ...f, status: "active", active_version_id: pub }],
  });
  expect(await conferirPublicacao(c, p, pub)).toEqual({ id, versao: data });
  await expect(propor()).rejects.toThrow("já é a versão publicada");
  t.followup_flow_versions.throwOnError.mockResolvedValue({
    data: { graph: { nodes: [] }, created_at: data },
  });
  await expect(conferirPublicacao(c, p)).rejects.toThrow();
  expect(POST).not.toHaveBeenCalled();
});
