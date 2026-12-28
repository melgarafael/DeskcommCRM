// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import {
  descobrirCatalogo,
  catalogoDoOperador,
  conferirCatalogoDoPlano,
} from "./catalogo-do-operador";
import type { DadosDoPlano } from "./plano";
import type { ContextoPlano } from "./preparar-plano";
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/navigation/interface", () => ({ destinosDaInterface: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: vi.fn() }));
vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesDaOrganizacao: vi.fn() }));
vi.mock("./preparar-plano", () => ({ Impedimento: class extends Error {} }));
const c = { org: "empresa", usuario: "pessoa", requestId: "consulta" } as ContextoPlano;
const auth = (role: "manager" | "admin", org = c.org) =>
  vi
    .mocked(requireRole)
    .mockResolvedValue({ ok: true, org: { orgId: org, role }, user: { id: c.usuario } } as never);
beforeEach(() => {
  vi.clearAllMocks();
  auth("admin");
  vi.mocked(modulosLigados).mockResolvedValue([]);
  vi.mocked(capacidadesDaOrganizacao).mockResolvedValue([]);
  vi.mocked(destinosDaInterface).mockReturnValue([
    { href: "/app/ai/agents" },
    { href: "/app/tasks" },
  ] as never);
});
it("descobre operações da empresa com as telas e privilégios usados na execução", async () => {
  const telas = ["/app/people", "/app/team", "/app/cadencias"];
  const consultar = async () => {
    vi.mocked(destinosDaInterface).mockReturnValue(telas.map((href) => ({ href })) as never);
    return (await descobrirCatalogo(c)).empresa.map((x) => x.acao);
  };
  auth("manager");
  expect(await consultar()).toEqual(["criar_cadencia"]);
  telas.push("/app/companies");
  expect(await consultar()).toEqual(["cadastrar_pessoa", "criar_cadencia"]);
  auth("admin");
  expect(await consultar()).toEqual(expect.arrayContaining(["alterar_papel", "acesso_da_equipe"]));
  telas.pop();
  expect(await consultar()).not.toContain("cadastrar_pessoa");
});
it("revalida acesso à tela de contatos para o passo de ficha da revisão", async () => {
  vi.mocked(destinosDaInterface).mockReturnValue([{ href: "/app/contacts" }] as never);
  expect((await catalogoDoOperador(c)).find((o) => o.id === "ficha")?.mcp).toBe(
    "crm_create_contact",
  );
  vi.mocked(destinosDaInterface).mockReturnValue([]);
  await expect(
    conferirCatalogoDoPlano(c, {
      via_catalogo: true,
      passos: [{ tipo: "ficha" }],
    } as DadosDoPlano),
  ).rejects.toThrow("permissão");
});

it("oferece apenas as operações das telas visíveis e do papel resolvido no servidor", async () => {
  expect((await catalogoDoOperador(c)).map((o) => o.id)).toEqual([
    "tarefa",
    "editar_instrucao_agente",
    "testar_agente",
    "publicar_agente",
    "reverter_agente",
    "apagar_tarefa",
    "editar_tarefa",
    "agente",
  ]);
  auth("manager");
  expect((await catalogoDoOperador(c)).map((o) => o.id)).toEqual([
    "tarefa",
    "apagar_tarefa",
    "editar_tarefa",
  ]);
  expect(modulosLigados).toHaveBeenCalledWith({}, c.org);
});
it("só oferece vínculos entre telas quando os recursos referenciados também estão visíveis", async () => {
  const telas = ["/app/ai/agents", "/app/ai/routers", "/app/ai/knowledge/sources"];
  const mostrar = () =>
    vi
      .mocked(destinosDaInterface)
      .mockReturnValue(telas.map((href) => ({ href })) as ReturnType<typeof destinosDaInterface>);
  mostrar();
  expect((await catalogoDoOperador(c)).map((o) => o.id)).toContain("acervo");
  expect((await catalogoDoOperador(c)).map((o) => o.id)).not.toContain("roteador");
  telas.push("/app/connections");
  mostrar();
  expect((await catalogoDoOperador(c)).map((o) => o.id)).toContain("roteador");
});
it("vincula a edição de setores à equipe visível, ao módulo efetivo e ao papel da sessão", async () => {
  const temSetor = async () => (await catalogoDoOperador(c)).some((o) => o.id === "editar_setor");
  auth("manager");
  vi.mocked(destinosDaInterface).mockReturnValue([{ href: "/app/team" }] as never);
  expect(await temSetor()).toBe(false);
  vi.mocked(modulosLigados).mockResolvedValue(["setores"]);
  expect(await temSetor()).toBe(true);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: c.org, role: "agent" },
    user: { id: c.usuario },
  } as never);
  expect(await temSetor()).toBe(false);
  auth("admin");
  vi.mocked(destinosDaInterface).mockReturnValue([]);
  expect(await temSetor()).toBe(false);
});
it("revalida a tela onde a etiqueta será aplicada, mesmo com Contatos visível", async () => {
  const dados = {
    via_catalogo: true,
    passos: [
      {
        tipo: "registro_comercial",
        efeito: { acao: "marcar", alvo: { origem: "conversa_selecionada" } },
      },
    ],
  } as DadosDoPlano;
  vi.mocked(destinosDaInterface).mockReturnValue([
    { href: "/app/contacts" },
    { href: "/app/inbox" },
  ] as never);
  await expect(conferirCatalogoDoPlano(c, dados)).resolves.toBeUndefined();
  vi.mocked(destinosDaInterface).mockReturnValue([{ href: "/app/contacts" }] as never);
  await expect(conferirCatalogoDoPlano(c, dados)).rejects.toThrow("permissão");
});
it("recusa outra empresa antes de consultar e revalida uma revisão se a permissão mudou", async () => {
  auth("admin", "outra");
  await expect(catalogoDoOperador(c)).rejects.toThrow("permissão");
  expect(modulosLigados).not.toHaveBeenCalled();
  auth("manager");
  await expect(
    conferirCatalogoDoPlano(c, {
      via_catalogo: true,
      passos: [{ tipo: "configuracao_ia", pedido: { tipo: "acervo" } }],
    } as DadosDoPlano),
  ).rejects.toThrow("permissão");
});

it("exige as telas da tarefa e do funil ao preparar e retomar uma rotina de entrada", async () => {
  auth("manager");
  const telas = ["/app/webhooks", "/app/kanban", "/app/tasks"];
  const mostrar = () =>
    vi.mocked(destinosDaInterface).mockReturnValue(telas.map((href) => ({ href })) as never);
  mostrar();
  const disponiveis = await catalogoDoOperador(c);
  expect(disponiveis.find((o) => o.id === "tarefa_de_entrada")?.preparar_com).toBe("propor_rotina");
  expect(disponiveis.find((o) => o.id === "estado_regra")?.preparar_com).toBe("propor_plano");
  const plano = {
    via_catalogo: true,
    passos: [
      {
        tipo: "rascunho",
        conteudo: { recurso: "automacao", efeito: { acao: "tarefa_de_entrada" } },
      },
    ],
  } as DadosDoPlano;
  await conferirCatalogoDoPlano(c, plano);
  telas.pop();
  mostrar();
  await expect(conferirCatalogoDoPlano(c, plano)).rejects.toThrow("permissão");
  expect((await catalogoDoOperador(c)).map((o) => o.id)).toContain("automacao");
});

it("nenhuma operação sobrevive ao ocultar a própria tela ou trocar a identidade", async () => {
  const { operacoes } = await import("./operacoes-revisaveis");
  const telas = [...new Set(operacoes.map((o) => o.tela))];
  for (const ausente of telas) {
    vi.mocked(destinosDaInterface).mockReturnValue(
      telas.filter((t) => t !== ausente).map((href) => ({ href })) as never,
    );
    const disponiveis = new Set((await catalogoDoOperador(c)).map((o) => o.id));
    for (const o of operacoes.filter((o) => o.tela === ausente))
      expect(disponiveis.has(o.id), o.id).toBe(false);
  }
  vi.mocked(destinosDaInterface).mockReturnValue(telas.map((href) => ({ href })) as never);
  auth("manager");
  const visiveis = await catalogoDoOperador(c);
  for (const o of operacoes.filter((o) => o.papel === "admin"))
    expect(
      visiveis.some((v) => v.id === o.id),
      o.id,
    ).toBe(false);
  await expect(catalogoDoOperador({ ...c, usuario: "outra pessoa" })).rejects.toThrow("permissão");
});
