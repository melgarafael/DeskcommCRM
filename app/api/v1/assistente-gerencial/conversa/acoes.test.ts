import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const atendimento = vi.hoisted(() => ({ telefonia: vi.fn(), conversas: vi.fn(), detalhe: vi.fn() }));
vi.mock("@/lib/telefonia/em-uso", () => ({ telefoniaEmUso: atendimento.telefonia }));
vi.mock("@/lib/escalacao/chamados", () => ({
  conversasVisiveisDosCasos: atendimento.conversas, lerChamado: atendimento.detalhe, listarChamados: vi.fn(),
}));
const m = vi.hoisted(() => ({ modelo: vi.fn(), ler: vi.fn(), radar: vi.fn(), bloqueio: false, papel: "manager", org: "org-a" }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (_role: string, { resource }: { resource: string }) => m.bloqueio && resource !== "metrics" ? { ok: false } : ({
    ok: true,
    org: { orgId: m.org, role: m.papel },
    user: { id: "pessoa", idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/assistente-gerencial/escolha", () => ({
  escolhaPermitida: async () => "permitida",
}));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: m.modelo }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: m.ler }) }));
vi.mock("@/lib/leads/radar-de-risco", () => ({ carregaRadarDeRisco: m.radar, RADAR_MIN_HOURS_PADRAO: 24 }));
import { POST } from "./route";
vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({ assistenteHabilitado: async (orgId: string) => orgId !== "empresa-desligada" }));
it("recusa o acesso direto ao diagnóstico do Studio desativado", async () => {
  m.org = "empresa-desligada";
  const resposta = await perguntar("/app/assistente/cccccccc-1111-4000-8000-000000000002");
  expect(resposta.status).toBe(404);
  expect(m.ler).not.toHaveBeenCalled();
  expect(m.modelo).not.toHaveBeenCalled();
});

function perguntar(pathname = "/app/kanban", destinos: string[] = [], conversa_id?: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify({
        contexto: { pathname, destinos, conversa_id },
        escolha: { provider: "teste", model: "teste" },
        mensagens: [{ role: "user", content: "Teste" }],
      }),
    }),
  );
}
it("pede a conversa na Inbox, mesmo se o modelo terminar sem texto", async () => {
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.rastrear_atendimento.execute({})).toEqual({ estado: "selecione_a_conversa_na_inbox" });
    return { result: { text: "" } };
  });
  const resposta = await perguntar("/app/inbox");
  expect((await resposta.json()).data.resposta).toContain("Abra a conversa");
  expect(m.ler).not.toHaveBeenCalled();
});
beforeEach(() => {
  vi.resetAllMocks();
  m.org = "org-a";
  m.bloqueio = false;
  m.papel = "manager";
});
it("devolve o horário conferido sem propor uma ação para uma pergunta de diagnóstico", async () => {
  const id = "cccccccc-1111-4000-8000-000000000002";
  const instante = "2026-11-28T18:30:00Z";
  const q = { eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn()
      .mockResolvedValueOnce({ data: { status: "open", bot_silenced_until: "infinity", contacts: { is_personal: false, ai_opt_out: false } } })
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: { id: "entrada", sent_at: instante } })
      .mockResolvedValueOnce({ data: null }) };
  m.ler.mockReturnValue({ select: () => q });
  m.modelo.mockImplementation(async ({ tools }) => {
    await tools.rastrear_atendimento.execute({});
    return { result: { text: "Revise a pausa." } };
  });
  const resposta = await perguntar("/app/inbox", [], id);
  expect((await resposta.json()).data).toMatchObject({
    resposta: expect.stringContaining(instante),
    acoes: [],
  });
});
it("responde com os avisos efetivamente lidos quando o modelo termina sem texto", async () => {
  m.papel = "admin";
  const leitura = {
    eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  m.ler.mockReturnValue({ select: () => leitura });
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_espera_ou_avisos.execute({ area: "avisos" })).toMatchObject({ avisos_ligados: false });
    return { result: { text: "" } };
  });
  const resultado = await perguntar();
  expect(resultado.status).toBe(200);
  expect((await resultado.json()).data.resposta).toBe("Os avisos estão desligados. Nenhuma entrega registrada.");
});
it.each([true, false])("oferece a escolha pelo nome somente se o responsável estiver ausente (%s)", async (pendente) => {
  const tipo = { id: "bbbbbbbb-1111-4000-8000-000000000002", name: "Consulta", is_active: true, service_enabled: false, default_owner_user_id: pendente ? null : "pessoa" };
  const consulta = { eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [tipo], error: null }) };
  m.ler.mockReturnValue({ select: () => consulta });
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.verificar_responsavel_agenda.execute({ nome: "Consulta" })).toMatchObject({ pode_propor: pendente });
    return { result: { text: "" } };
  });
  const resposta = await perguntar();
  const { data } = await resposta.json();
  expect(consulta.eq).toHaveBeenCalledWith("organization_id", m.org);
  expect(data.fontes).toContain("responsavel_agenda");
  expect(data.resposta).toBe(pendente ? "Definir responsável" : "Consulta — O tipo já tem responsável.");
  expect(data.acoes).toEqual(pendente ? [{ href: `/app/settings/tenant/agenda#tipo-${tipo.id}`, rotulo: "Consulta", organizacao_da_proposta: m.org }] : []);
});
it.each(["org-a", "org-b"])(
  "verifica a agenda do tenant da sessão a partir do Kanban (%s)",
  async (org) => {
    m.org = org;
    const eq = vi.fn().mockResolvedValue({ data: [], error: null });
    m.ler.mockReturnValue({ select: () => ({ eq }) });
    m.modelo.mockImplementation(async ({ tools }) => {
      expect(await tools.consultar_configuracao.execute({ area: "agenda" })).toMatchObject({
        agenda: { tipos_ativos: 0 },
      });
      return { result: { text: "Verificado" } };
    });
    const r = await perguntar();
    expect((await r.json()).data.fontes).toContain("agenda");
    expect(eq).toHaveBeenCalledWith("organization_id", org);
  },
);
it("recusa diagnóstico de conexões ao gestor pela tela e pela ferramenta", async () => {
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_configuracao.execute({ area: "conexoes" })).toEqual({
      estado: "acesso_restrito",
    });
    return { result: { text: "Acesso restrito" } };
  });
  expect((await perguntar("/app/connections")).status).toBe(200);
  expect(m.ler).not.toHaveBeenCalled();
});
it("responde sobre o produto com fonte e atalho e sem ler dados da empresa", async () => {
  m.papel = "admin";
  m.modelo.mockImplementation(async ({ tools }) => {
    const manual = await tools.consultar_manual.execute({ assunto: "duração da consulta" });
    expect(manual.resultados[0].passos.length).toBeGreaterThan(0);
    // Um provedor pode terminar na chamada de ferramenta, sem texto final.
    return { result: { text: "" } };
  });
  const resposta = await perguntar("/app/kanban", ["/app/settings/tenant/agenda"]);
  expect((await resposta.json()).data).toMatchObject({
    resposta: expect.stringMatching(/agendamento|consulta/i),
    fontes: ["manual_do_produto"],
    acoes: [{ href: "/app/settings/tenant/agenda" }],
  });
  expect(m.ler).not.toHaveBeenCalled();
});
it.each([
  ["automacao", "automation_rules"],
  ["followup", "followup_flow_pointers"],
])("busca %s pelo nome somente na empresa da sessão", async (tipo, tabela) => {
  const consulta = {
    eq: vi.fn().mockReturnThis(),
    neq: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  m.ler.mockReturnValue({ select: () => consulta });
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.verificar_recurso.execute({ tipo, nome: "Exemplo" })).toEqual({
      estado: "nao_encontrado",
    });
    return { result: { text: "Não encontrado." } };
  });
  expect((await perguntar()).status).toBe(200);
  expect(m.ler).toHaveBeenCalledWith(tabela);
  expect(consulta.eq).toHaveBeenCalledWith("organization_id", m.org);
  if (tipo === "followup") expect(consulta.neq).toHaveBeenCalledWith("surface", "atendimento");
});
it.each([
  { data: [], estado: "nao_encontrado" },
  { data: [{ id: "um" }, { id: "dois" }], estado: "nome_ambiguo" },
])(
  "não atribui diagnóstico a um agente quando o nome resulta em $estado",
  async ({ data, estado }) => {
    const consulta = {
      eq: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data, error: null }),
    };
    m.ler.mockReturnValue({ select: () => consulta });
    m.modelo.mockImplementation(async ({ tools }) => {
      expect(
        await tools.verificar_recurso.execute({ tipo: "agente", nome: "Recepção fictícia" }),
      ).toEqual({
        estado,
      });
      return { result: { text: "Verifique qual agente deseja consultar." } };
    });
    expect((await perguntar()).status).toBe(200);
    expect(consulta.eq).toHaveBeenCalledWith("organization_id", m.org);
    expect(consulta.eq).toHaveBeenCalledWith("name", "Recepção fictícia");
    expect(m.ler).toHaveBeenCalledTimes(1);
  },
);

const exemploId = "bbbbbbbb-1111-4000-8000-000000000003";
const perguntaRadar = { grupo: "sem_proximo_passo" };

it("usa a situação nativa da ligação, com horário e duração e sem conteúdo da chamada", async () => {
  atendimento.telefonia.mockResolvedValue(true);
  const contato = { eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [{ id: exemploId }] }) };
  const ligacao = { eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { direction: "outbound", status: "ended", end_reason: "busy", duration_ms: 2000, started_at: "inicio", ended_at: "fim" } }) };
  m.ler.mockImplementation(tabela => ({ select: () => tabela === "contacts" ? contato : ligacao }));
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_ultima_ligacao.execute({ nome: "Contato de teste" })).toEqual({
      estado: "verificado", situacao: "busy", duracao_segundos: 2, inicio: "inicio", fim: "fim", direcao: "outbound",
    });
    return { result: { text: "O registro indica ocupado." } };
  });
  expect((await (await perguntar()).json()).data.fontes).toContain("telefonia");
  expect(ligacao.eq).toHaveBeenCalledWith("provider", "sip");
  expect(ligacao.eq).toHaveBeenCalledWith("contacts.is_personal", false);
  expect(ligacao.eq).toHaveBeenCalledWith("organization_id", m.org);
});

it("limita o caso às conversas operacionais visíveis e retorna só a última providência", async () => {
  atendimento.conversas.mockResolvedValue(["visivel", "pessoal"]);
  const q = { eq: vi.fn().mockReturnThis(), in: vi.fn().mockResolvedValue({ data: [{ id: "visivel" }] }) };
  m.ler.mockReturnValue({ select: () => q });
  atendimento.detalhe.mockResolvedValue({ id: exemploId, title: "Caso fictício", status: "closed", events: [
    { kind: "opened", body: "conteúdo privado" }, { kind: "closed", actor_kind: "human", created_at: "fim", human_action: "resolve" },
  ] });
  m.modelo.mockImplementation(async ({ tools }) => {
    const r = await tools.consultar_casos.execute({ estado: "fechados", caso_id: exemploId });
    expect(r).toMatchObject({ situacao: "closed", ultima_providencia: { evento: "closed", ator: "human", em: "fim" } });
    expect(JSON.stringify(r)).not.toContain("conteúdo privado");
    return { result: { text: "Caso encerrado." } };
  });
  expect((await (await perguntar()).json()).data.fontes).toContain("casos");
  expect(q.eq).toHaveBeenCalledWith("contacts.is_personal", false);
  expect(atendimento.detalhe).toHaveBeenCalledWith(expect.anything(), m.org, exemploId, { visiveisPara: ["visivel"] });
});

it("apresenta o próximo passo de implantação sem expor o estado bruto da empresa", async () => {
  const q = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({
    data: { onboarding_state: { welcome: { accepted_at: "2026-11-28", timezone: "UTC", display_name: "Nome reservado" } }, onboarded_at: null }, error: null,
  }) };
  m.ler.mockReturnValue({ select: () => q });
  m.modelo.mockImplementation(async ({ tools }) => {
    const r = await tools.consultar_implantacao.execute({});
    expect(r).toMatchObject({ estado: "verificado", proxima_tela: "/onboarding/connect-whatsapp" });
    expect(JSON.stringify(r)).not.toContain("Nome reservado");
    return { result: { text: "O próximo passo é conectar o telefone." } };
  });
  expect((await (await perguntar()).json()).data.fontes).toContain("primeiro_acesso");
  expect(q.eq).toHaveBeenCalledWith("id", m.org);
});

it("conta vínculos aceitos, sem aceite e revogados separadamente dentro da organização", async () => {
  const contagens = [4, 2, 1];
  const q = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    then(resolve: (value: unknown) => void) { resolve({ error: null, count: contagens.shift() }); } };
  m.ler.mockReturnValue({ select: () => q });
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_equipe.execute({})).toEqual({ estado: "verificado", aceitos: 4, sem_aceite: 2, revogados: 1 });
    return { result: { text: "Quatro vínculos aceitos." } };
  });
  expect((await (await perguntar()).json()).data.fontes).toContain("equipe");
  expect(q.eq.mock.calls).toEqual(Array(3).fill(["organization_id", m.org]));
  expect(q.not).toHaveBeenCalledWith("revoked_at", "is", null);
});

it("não prepara tarefa em nome de oportunidade pessoal ou homônima", async () => {
  const publico = { title: "Mesmo título", contact_id: "a", crm_pipelines: { name: "A" }, contacts: { is_personal: false } };
  const q = { eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValueOnce({ data: [
    { ...publico, id: "pessoal", contacts: { is_personal: true } },
  ] }).mockResolvedValueOnce({ data: [{ ...publico, id: "1" }, { ...publico, id: "2", crm_pipelines: { name: "B" } }] }) };
  m.ler.mockReturnValue({ select: () => q });
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_oportunidade.execute({ titulo: publico.title })).toEqual({ estado: "nao_encontrado" });
    expect(await tools.consultar_oportunidade.execute({ titulo: publico.title })).toMatchObject({ estado: "titulo_ambiguo", funis: ["A", "B"] });
    return { result: { text: "Escolha o funil." } };
  });
  expect((await (await perguntar()).json()).data.tarefa).toBeUndefined();
});
it("usa a leitura do Radar da sessão para vincular a tarefa e converte o prazo no fuso da empresa", async () => {
  m.radar.mockResolvedValue({
    total_sem_proximo_passo: 1,
    sem_proximo_passo: [{ id: exemploId, contact_id: "contato", contact_name: "Fictício", aberta_em: "2026-11-27", conversation_id: "conversa" }],
  });
  m.modelo.mockImplementation(async ({ tools }) => {
    const leitura = await tools.consultar_radar.execute(perguntaRadar);
    expect(leitura.itens).toEqual([expect.objectContaining({ titulo: "Fictício", id: exemploId })]);
    return { result: { steps: [{ toolCalls: [{ toolName: "preparar_tarefa",
      input: { title: "Retomar", description: "", alvo_conferido: exemploId, prazo: "2026-11-29", hora: "14:00", para_mim: true },
    }] }] } };
  });
  const r = await perguntar("/app/radar");
  expect((await r.json()).data.tarefa).toMatchObject({ prazo_iso: "2026-11-29T17:00:00.000Z", para_mim: true,
    vinculo: { demanda_id: exemploId, contact_id: "contato", href: "/app/inbox?id=conversa", rotulo: "Fictício" } });
  expect(m.radar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organizationId: m.org, humanRole: "manager", somenteOperacionais: true }));
});
it("recusa vínculo sugerido sem leitura e preserva uma falha de consulta", async () => {
  m.radar.mockRejectedValue(new Error("indisponivel"));
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools.consultar_radar.execute(perguntaRadar)).toEqual({ estado: "indisponivel" });
    return { result: { steps: [{ toolCalls: [{ toolName: "preparar_tarefa", input: { title: "Retomar", description: "", alvo_conferido: exemploId } }] }] } };
  });
  expect((await perguntar("/app/radar")).status).toBe(422);
});
it.each(["consultar_radar", "consultar_casos", "consultar_ultima_ligacao", "consultar_implantacao", "consultar_equipe", "consultar_oportunidade", "consultar_contato", "preparar_contato", "preparar_negocio", "consultar_minhas_tarefas"])("confere o acesso de novo antes de %s", async ferramenta => {
  m.bloqueio = true;
  m.modelo.mockImplementation(async ({ tools }) => {
    expect(await tools[ferramenta].execute(perguntaRadar)).toEqual({ estado: "acesso_restrito" });
    return { result: { text: "Acesso restrito." } };
  });
  await perguntar();
  expect(m.ler).not.toHaveBeenCalled();
  expect(m.radar).not.toHaveBeenCalled();
});

it("prepara a tarefa na organização da sessão e aguarda o formulário para gravar", async () => {
  const tarefa = { title: "Conferir", description: "Exemplo fictício" };
  m.modelo.mockResolvedValue({
    result: { steps: [{ toolCalls: [{ toolName: "preparar_tarefa", input: tarefa }] }] },
  });
  expect((await (await perguntar()).json()).data).toMatchObject({
    tarefa,
    organizacao_da_proposta: m.org,
  });
  expect(m.ler).not.toHaveBeenCalled();
});

it("a empresa desligada não inicia conversa nem fora do Studio", async () => {
  m.org = "empresa-desligada";
  expect((await perguntar("/app/inbox")).status).toBe(404);
  expect(m.modelo).not.toHaveBeenCalled();
  expect(m.ler).not.toHaveBeenCalled();
});
