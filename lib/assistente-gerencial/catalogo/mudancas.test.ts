import { randomUUID } from "node:crypto";
import { it, expect, vi, beforeEach } from "vitest";
import { validarCorrecao } from "./tratamento-do-contato";
import { prepararEtapa, revisarEtapa, gravarEtapa, conferirEtapa } from "./etapa-do-funil";
import { proporResponsavelDoNegocio, revisarResponsavelDoNegocio } from "./responsavel-do-negocio";
import { pedidoVersao, pedidoEtapa } from "./mudancas-schema";
import { type ContextoPlano } from "./preparar-plano";
import { proporMudanca } from "./mudancas";
import {
  compararVersoes,
  motivoDaPublicacao,
  conferirVersao,
  revisarVersao,
  prepararVersao,
  gravarVersao,
} from "./versao-do-agente";
const e = vi.hoisted(() => ({
  ler: vi.fn(),
  criar: vi.fn(),
  autorizar: vi.fn(),
  recibo: vi.fn(),
  consultar: vi.fn(),
  pessoas: vi.fn(),
  papel: vi.fn(),
  publicar: vi.fn(),
  reverter: vi.fn(),
}));
vi.mock("@/lib/leads/stage-operations", () => ({ lerFunil: e.ler, criarEtapa: e.criar }));
vi.mock("@/lib/ai/agents/edicao", () => ({
  publicarVersao: e.publicar,
  reverterParaVersao: e.reverter,
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: e.papel }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("./catalogo-do-operador", () => ({ catalogoDoOperador: e.autorizar }));
vi.mock("./rotina-do-negocio", () => ({ examinarNegocio: e.consultar }));
vi.mock("./fila-do-operador", () => ({ membrosDaEquipe: e.pessoas }));
vi.mock("../recibo-do-operador", () => ({ reciboDaOperacao: e.recibo }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("./preparar-plano", () => ({
  acesso: async () => ({ org: { role: "manager" } }),
  semDisparo: async () => {},
  Impedimento: class extends Error {},
  mudou: "mudou",
  unico: (a: unknown[], m: string) => {
    if (a.length !== 1) throw Error(m);
    return a[0];
  },
  buscarFunilAtivo: async () => ({ id: "funil", name: "Loja" }),
}));
const alvo = randomUUID(),
  usuario = randomUUID(),
  org = randomUUID();
const colunas = [
  { id: alvo, name: "Novo", position: 1, is_archived: false },
  { id: randomUUID(), name: "Teste", position: 2, is_archived: false },
];
const bancos: Record<string, unknown> = {};
const linha = { system_prompt: "Original", model: "teste", tool_ids: [], channel_session_id: null };
function tabela(nome: string) {
  let uma = false;
  const q = {
    select: () => q,
    eq: () => q,
    is: () => q,
    limit: () => q,
    order: () => q,
    maybeSingle: () => {
      uma = true;
      return q;
    },
    throwOnError: async () => ({
      data: uma && nome === "ai_agent_versions" ? linha : bancos[nome],
    }),
  };
  return q;
}
const c = {
  org,
  usuario,
  requestId: randomUUID(),
  db: { from: tabela },
} as unknown as ContextoPlano;
const criar = { acao: "criar_etapa" as const, funil: "Loja", novo: "Visita" };
const arquivar = { acao: "arquivar_etapa" as const, funil: "Loja", atual: "Novo" };
const pedido = { acao: "publicar_agente" as const, agente: "Equipe", numero: 2 };
const agente = { id: randomUUID(), published_version_id: randomUUID(), paused_at: null };
const versao = { id: randomUUID(), version_number: 2, status: "draft", published_at: null };
const anterior = {
  id: agente.published_version_id,
  version_number: 1,
  status: "published",
  published_at: "2026-05-10",
};
beforeEach(() => {
  vi.resetAllMocks();
  linha.system_prompt = "Original";
  e.autorizar.mockResolvedValue([]);
  e.ler.mockResolvedValue(colunas);
  e.papel.mockResolvedValue({
    ok: true,
    user: { id: usuario },
    org: { orgId: org, role: "admin" },
  });
  bancos.crm_leads = [];
  bancos.ai_agents = [agente];
  bancos.ai_agent_versions = [versao, anterior];
});
it("exige o valor da própria mensagem e bloqueia usar o apelido como telefone", () => {
  expect(() =>
    validarCorrecao("phone_number", "+12025550101", "Passe para +1 (202) 555-0101."),
  ).not.toThrow();
  expect(() =>
    validarCorrecao("phone_number", "+12025550102", "Passe para +1 (202) 555-0101."),
  ).toThrow();
  expect(() => validarCorrecao("email", "a@example.org", "Troque para ba@example.org")).toThrow();
  expect(() =>
    validarCorrecao("email", "a@example.org", "Troque para a@example.org."),
  ).not.toThrow();
  expect(() => validarCorrecao(undefined, "+12025550101", "")).toThrow();
});
it("recusa dados do tenant e movimentação implícita", () => {
  expect(pedidoEtapa.safeParse({ ...arquivar, destino: "Teste" }).success).toBe(false);
  expect(pedidoVersao.safeParse({ ...pedido, organization_id: org }).success).toBe(false);
});
it("nenhuma ação fora do catálogo do operador", async () => {
  await expect(proporMudanca(c, criar)).rejects.toThrow("permissão");
  await expect(proporMudanca(c, pedido)).rejects.toThrow("permissão");
  expect(e.ler).not.toHaveBeenCalled();
});
it("recusa etapa de desfecho, ocupada, inexistente ou a última aberta", async () => {
  bancos.crm_leads = [{ id: randomUUID() }];
  await expect(prepararEtapa(c, arquivar)).rejects.toThrow("negócios");
  bancos.crm_leads = [];
  for (const grupo of [[{ ...colunas[0], is_won: true }, colunas[1]], [colunas[0]], []]) {
    e.ler.mockResolvedValueOnce(grupo);
    await expect(prepararEtapa(c, arquivar)).rejects.toThrow();
  }
});
it("bloqueia a etapa que mudou antes da confirmação e exige releitura", async () => {
  const p = await prepararEtapa(c, criar);
  expect(e.criar).not.toHaveBeenCalled();
  e.ler.mockResolvedValue([...colunas, { id: randomUUID(), name: "Outra" }]);
  await expect(revisarEtapa(c, p)).rejects.toThrow("mudou");
  await expect(gravarEtapa(c, p, vi.fn())).rejects.toThrow("mudou");
  expect(e.criar).not.toHaveBeenCalled();
  e.recibo.mockResolvedValue({ id: alvo });
  await expect(conferirEtapa(c, p)).rejects.toThrow("mudou");
});
it("impede trocar responsável por engano ou depois de uma mudança concorrente", async () => {
  const dono = randomUUID(),
    x = {
      id: alvo,
      title: "Evento",
      status: "open",
      pessoa: "Joana",
      contact_id: randomUUID(),
      pipeline_id: randomUUID(),
      stage_id: randomUUID(),
      owner_user_id: dono,
      updated_at: "1",
    };
  e.autorizar.mockResolvedValue([{ id: "responsavel_do_negocio" }]);
  e.consultar.mockResolvedValue({ x, diagnostico: null });
  e.pessoas.mockResolvedValue([
    { user_id: dono, full_name: "Lia" },
    { user_id: usuario, full_name: "Eva" },
  ]);
  const q = { negocio: "Evento", pessoa: null, regra: null, responsavel: "Eva" };
  await expect(proporResponsavelDoNegocio(c, q)).rejects.toThrow();
  const p = (await proporResponsavelDoNegocio(c, { ...q, substituir: "Lia" })).dados.passos[0];
  if (p?.tipo !== "responsavel_do_negocio") throw Error();
  expect(p.anterior?.id).toBe(dono);
  e.consultar.mockResolvedValue({ x: { ...x, owner_user_id: usuario } });
  await expect(revisarResponsavelDoNegocio(c, p)).rejects.toThrow();
});
it("não publica versão de outra empresa nem rascunho alterado", async () => {
  e.papel.mockResolvedValueOnce({ ok: true, user: { id: usuario }, org: { orgId: randomUUID() } });
  await expect(prepararVersao(c, pedido)).rejects.toThrow("permissão");
  await expect(prepararVersao(c, { ...pedido, numero: 1 })).rejects.toThrow("versão");
  const p = await prepararVersao(c, pedido);
  bancos.ai_agents = [{ ...agente, published_version_id: null }];
  await expect(revisarVersao(c, p)).rejects.toThrow("mudou");
  await expect(gravarVersao(c, p, vi.fn())).rejects.toThrow("mudou");
  expect(e.publicar).not.toHaveBeenCalled();
  await expect(conferirVersao(c, p)).rejects.toThrow("mudou");
});

it("verifica o conteúdo da versão e a autorização antes de publicar", async () => {
  const p = await prepararVersao(c, pedido);
  const efeito = vi.fn();
  linha.system_prompt = "Mudança de outra aba";
  await expect(gravarVersao(c, p, efeito)).rejects.toThrow("mudou");
  expect(efeito).not.toHaveBeenCalled();
  expect(e.publicar).not.toHaveBeenCalled();
  linha.system_prompt = "Original";
  e.publicar.mockResolvedValueOnce({ ok: true });
  await gravarVersao(c, p, efeito);
  expect(efeito).toHaveBeenCalledOnce();
  expect(e.publicar).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      orgId: org,
      agentId: agente.id,
      versionId: versao.id,
      impressaoVista: p.impressao,
      ator: { userId: usuario, apiTokenId: null, requestId: p.operacao },
    }),
  );
});
it("restaura só uma versão já publicada e exige a conferência do novo ponteiro", async () => {
  const ativa = { ...anterior, id: randomUUID(), version_number: 3 };
  bancos.ai_agents = [{ ...agente, published_version_id: ativa.id }];
  bancos.ai_agent_versions = [ativa, versao, anterior];
  const q = { ...pedido, acao: "reverter_agente" as const };
  await expect(prepararVersao(c, q)).rejects.toThrow("versão");
  const p = await prepararVersao(c, { ...q, numero: 1 });
  e.reverter.mockResolvedValueOnce({ ok: true });
  await gravarVersao(c, p, vi.fn());
  expect(e.reverter).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ versionId: anterior.id, orgId: org }),
  );
  await expect(conferirVersao(c, p)).rejects.toThrow("mudou");
});
it("diferencia a falta de canal de um erro interno sem revelar detalhes técnicos", () => {
  expect(motivoDaPublicacao("channel_session_not_found")).toContain("canal");
  expect(motivoDaPublicacao("credential_inactive")).toContain("Provedores");
  expect(motivoDaPublicacao("detalhe privado")).not.toContain("privado");
});

it("mostra versões apenas ao administrador e omite o conteúdo e os identificadores", async () => {
  const r = await compararVersoes(c, "Equipe", null);
  expect(r).toMatchObject({
    publicada: 1,
    consultada: 2,
    situacao: "draft",
    alteracoes_verificadas: [],
  });
  for (const s of [linha.system_prompt, agente.id, versao.id, anterior.id])
    expect(JSON.stringify(r)).not.toContain(s);
  await expect(compararVersoes(c, "Equipe", 7)).rejects.toThrow(/versão/);
  e.papel.mockResolvedValue({ ok: false });
  await expect(compararVersoes(c, "Equipe", 2)).rejects.toThrow(/permissão/);
});
