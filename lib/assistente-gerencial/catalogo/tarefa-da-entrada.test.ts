import { randomUUID } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { montarRegra } from "./rotinas";
import { ensaiarCaptacao, lerRegraDeCaptacao, resolverTarefaDaEntrada } from "./tarefa-da-entrada";
import type { ContextoPlano } from "./preparar-plano";
import type { Rascunho, Rotina } from "./plano";
const ctx = vi.hoisted(() => ({ permissao: vi.fn(), membros: vi.fn(), adm: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: ctx.permissao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: ctx.adm }));
vi.mock("@/app/api/v1/team/assignable/route", () => ({
  GET: async () => Response.json({ data: await ctx.membros() }),
}));
const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID(),
  pessoa = randomUUID();
const funil = { id: randomUUID(), nome: "Loja", versao: new Date().toISOString() };
const destino = { funil, etapa: null };
const fonte = { id, nome: "Festival", ativa: true };
const alvo = { entrada: fonte, responsavel: { id: pessoa, nome: "Lia" } };
const efeito = {
  acao: "tarefa_de_entrada" as const,
  entrada: "Festival",
  responsavel: "Lia",
  titulo: "Retomar",
  vence_em_dias: 1,
};
const r: Extract<Rotina, { recurso: "automacao" }> = {
  recurso: "automacao",
  nome: "Ligações",
  evento: "lead.created",
  etiqueta: null,
  recorte: { funil: "Loja", etapa: null },
  efeito,
};
const p: Rascunho = {
  tipo: "rascunho",
  conteudo: r,
  id: randomUUID(),
  fluxo_id: null,
  versao: null,
  destino,
};
function consulta(data: unknown, count?: number) {
  const t = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
    throwOnError: async () => ({ data, count }),
  };
  return t;
}
function simular() {
  const x = { id, name: "Festival", default_pipeline_id: funil.id, is_active: true };
  const entradas = [x];
  const tabelas = {
    webhook_sources: consulta(entradas),
    crm_pipelines: consulta({ id: funil.id, name: funil.nome }),
  };
  const c = {
    db: { from: (k: keyof typeof tabelas) => tabelas[k] },
    org,
    usuario,
  } as unknown as ContextoPlano;
  return { tabelas, x, c, entradas };
}
const montar = () => montarRegra(r, null, destino, undefined, alvo);
beforeEach(() => {
  vi.resetAllMocks();
  ctx.permissao.mockResolvedValue({ ok: true, org: { orgId: org }, user: { id: usuario } });
  ctx.membros.mockResolvedValue([{ user_id: pessoa, full_name: "Lia" }]);
});
describe("tarefas por entrada", () => {
  it("filtra a origem, o funil e a etiqueta pelo avaliador nativo", () => {
    const regra = montarRegra({ ...r, etiqueta: "site" }, null, destino, undefined, alvo);
    expect(ensaiarCaptacao(regra)).toEqual({
      entrada_correta: true,
      outra_entrada: false,
      sem_origem: false,
      outro_funil: false,
      sem_etiqueta: false,
    });
    expect(regra.actions[0]).toMatchObject({
      config: { atribuir_a: { usuario_id: pessoa }, vence_em_dias: 1 },
    });
  });
  it("atribui dinamicamente ao vendedor sem inventar um responsável", () => {
    const regra = montarRegra(
      { ...r, efeito: { ...efeito, responsavel: null } },
      null,
      destino,
      undefined,
      { ...alvo, responsavel: null },
    );
    expect(regra.actions[0]).toMatchObject({ config: { atribuir_a: "dono_do_lead" } });
    expect(ensaiarCaptacao(regra)?.sem_etiqueta).toBe(true);
  });
  it("recusa ampliar a regra, misturar um gatilho de etapa ou trocar a pessoa", () => {
    expect(() => montarRegra(r, null, destino)).toThrow();
    expect(() =>
      montarRegra({ ...r, evento: "lead.won" }, null, destino, undefined, alvo),
    ).toThrow();
    expect(() =>
      montarRegra(r, null, destino, undefined, { ...alvo, responsavel: null }),
    ).toThrow();
    expect(ensaiarCaptacao({ ...montar(), trigger_config: {} })).toBeNull();
  });
  it("exige uma única entrada da empresa, no funil escolhido", async () => {
    const { c, entradas, tabelas, x } = simular();
    expect(await resolverTarefaDaEntrada(c, p)).toEqual(alvo);
    expect(tabelas.webhook_sources.eq).toHaveBeenCalledWith("organization_id", org);
    entradas.push(x);
    await expect(resolverTarefaDaEntrada(c, p)).rejects.toThrow(/única/);
    entradas.pop();
    x.default_pipeline_id = randomUUID();
    await expect(resolverTarefaDaEntrada(c, p)).rejects.toThrow(/diferentes/);
  });
  it("recusa equipe ambígua ou autorização de outra empresa", async () => {
    const { c } = simular();
    ctx.membros.mockResolvedValue([
      { full_name: "Lia", user_id: pessoa },
      { full_name: "Lia", user_id: usuario },
    ]);
    await expect(resolverTarefaDaEntrada(c, p)).rejects.toThrow(/único/);
    ctx.permissao.mockResolvedValue({
      ok: true,
      org: { orgId: randomUUID() },
      user: { id: usuario },
    });
    await expect(resolverTarefaDaEntrada(c, p)).rejects.toThrow(/permissão/);
  });
  it("recusa ações adicionais e atribuição a pessoa removida", async () => {
    const { c } = simular();
    const regra = montar();
    expect(
      await lerRegraDeCaptacao(c, { ...regra, actions: [...regra.actions, ...regra.actions] }),
    ).toBeNull();
    ctx.membros.mockResolvedValue([]);
    await expect(lerRegraDeCaptacao(c, regra)).rejects.toThrow(/responsável/);
  });
  it("protege a ativação de pendências da mesma origem e de leitura incompleta", async () => {
    const { c } = simular();
    const cartao = randomUUID(),
      itens: { id: string }[] = [];
    const tabelas = { event_log: consulta([{ entity_id: cartao }], 1), crm_leads: consulta(itens) };
    ctx.adm.mockReturnValue({ from: (k: keyof typeof tabelas) => tabelas[k] });
    expect(await lerRegraDeCaptacao(c, montar(), true)).toMatchObject({ titulo: "Retomar" });
    for (const t of Object.values(tabelas))
      expect(t.eq).toHaveBeenCalledWith("organization_id", org);
    expect(tabelas.crm_leads.eq).toHaveBeenCalledWith("source_metadata->>webhook_source_id", id);
    expect(tabelas.event_log.eq).toHaveBeenCalledWith("entity_kind", "crm_lead");
    itens.push({ id: cartao });
    await expect(lerRegraDeCaptacao(c, montar(), true)).rejects.toThrow(/fila/);
    tabelas.event_log = consulta([], 101);
    await expect(lerRegraDeCaptacao(c, montar(), true)).rejects.toThrow(/fila/);
    expect(await lerRegraDeCaptacao(c, montar(), false)).toMatchObject({ titulo: "Retomar" });
  });
});
