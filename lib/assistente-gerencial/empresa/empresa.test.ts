import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  prepararAjustes,
  preferencias,
  aplicarAjuste,
  revisarAjuste,
  conferirAjuste,
} from "./ajustes";
import {
  campos,
  pedidoDeAjustes,
  passoDeAjuste,
  telasDosAjustes,
  type Grupo,
  type Campo,
} from "./schema";
import { consultarAreas, consultaDeAreas, fontes, resumir } from "./leituras";
import { pedidoDeModelos } from "./modelos-schema";
const mocks = vi.hoisted(() => {
  const telas = vi.fn();
  const banco: Record<string, Record<string, unknown>> = {};
  const patch = vi.fn();
  function rota(g: string, sub = "") {
    return {
      GET: async () => Response.json({ data: sub ? { [sub]: banco[g] } : banco[g] }),
      PATCH: async (r: Request) => {
        const valores = await r.json();
        patch(g, valores);
        banco[g] = { ...banco[g], ...(g === "operacao" ? valores.relatorio : valores) };
        return Response.json({ data: {} });
      },
    };
  }
  return { banco, patch, telas, rota };
});
vi.mock("./preferencias-nativas", () => ({
  lerPreferencia: async (_: unknown, g: string) => ({
    d: { ...mocks.banco[g] },
    executar: async (d: Record<string, unknown>) => {
      mocks.patch(g, d);
      mocks.banco[g] = d;
      return true;
    },
  }),
}));
vi.mock("./cadastro", () => ({
  lerCadastro: async () => ({
    d: { ...mocks.banco.cadastro },
    executar: async (d: Record<string, unknown>) => {
      mocks.patch("cadastro", d);
      mocks.banco.cadastro = d;
      return true;
    },
  }),
}));
vi.mock("./acesso", () => ({ telasDaSessao: mocks.telas }));
vi.mock("../assinatura-do-plano", () => ({ assinarPlano: (dados: unknown) => ({ dados }) }));
vi.mock("@/app/api/v1/settings/assinatura/route", () => mocks.rota("assinatura", ""));
vi.mock("@/app/api/v1/settings/atendimento/route", () => mocks.rota("atendimento", "satisfacao"));
vi.mock("@/app/api/v1/agenda/configuracao/route", () => mocks.rota("agenda", ""));
vi.mock("@/app/api/v1/settings/campanhas/route", () => mocks.rota("campanhas", "configuracao"));
vi.mock("@/app/api/v1/settings/proposals/route", () => mocks.rota("propostas", ""));
vi.mock("@/app/api/v1/operacao/configuracao/route", () => mocks.rota("operacao", "relatorio"));
vi.mock("@/app/api/v1/metrics/atrito/route", () => mocks.rota("atrito", "regua"));
vi.mock("@/app/api/v1/ai/budget/route", () => mocks.rota("orcamento", ""));
vi.mock("@/app/api/v1/agenda/lista-de-espera/route", () => mocks.rota("espera", "config"));
const c = { org: randomUUID(), usuario: randomUUID(), requestId: randomUUID() };
const nomes = Object.keys(campos) as Campo[];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.telas.mockResolvedValue(new Set(Object.values(telasDosAjustes)));
  for (const g of Object.keys(telasDosAjustes)) mocks.banco[g] = { protegido: "nao devolver" };
  for (const { grupo, chave, limites } of Object.values(campos))
    mocks.banco[grupo]![chave] = limites ? limites[0] : false;
  mocks.banco.cadastro = { display_name: "Empresa", timezone: "UTC", locale: "en" };
  mocks.banco.campanhas!.intervalo_max_segundos = 86400;
  mocks.banco.campanhas!.janela_fim_hora = 24;
  mocks.banco.espera!.prazo_maximo_minutos = 1440;
});
const montar = async (campo: Campo, valor: string | boolean | number) =>
  passoDeAjuste.parse(
    (await prepararAjustes(c, { alteracoes: [{ campo, valor }] })).dados.passos[0],
  );
describe("Preferências da empresa", () => {
  it("recusa fusos, idiomas e nomes inválidos", () => {
    for (const [campo, valor] of [
      ["nome_de_exibicao", "  "],
      ["idioma_padrao", "xx"],
      ["fuso_da_empresa", "UTC+5"],
      ["fuso_da_empresa", "America/Inexistente"],
      ["assinar_humanos", "true"],
    ])
      expect(pedidoDeAjustes.safeParse({ alteracoes: [{ campo, valor }] }).success).toBe(false);
  });
  it.each(nomes)("prepara, grava e confere %s sem repetir o efeito", async (campo) => {
    const { grupo, chave, limites } = campos[campo];
    const valor =
      campo === "nome_de_exibicao"
        ? "Laboratório"
        : campo === "fuso_da_empresa"
          ? "America/Manaus"
          : campo === "idioma_padrao"
            ? "pt-BR"
            : limites
              ? mocks.banco[grupo]![chave] === limites[1]
                ? limites[0]
                : limites[1]
              : true;
    const p = await montar(campo, valor);
    expect(JSON.stringify(p)).not.toContain("nao devolver");
    expect(mocks.patch).not.toHaveBeenCalled();
    await expect(conferirAjuste(c, p)).rejects.toThrow();
    await revisarAjuste(c, p, false);
    const antes = vi.fn(async () => {});
    await aplicarAjuste(c, p, antes);
    expect(antes).toHaveBeenCalledOnce();
    expect(mocks.banco[grupo]![chave]).toBe(valor);
    expect((await conferirAjuste(c, p)).estado).toBe(p.esperado);
    await revisarAjuste(c, p, true);
    await expect(aplicarAjuste(c, p, antes)).rejects.toThrow();
    expect(mocks.patch).toHaveBeenCalledOnce();
    expect(
      pedidoDeAjustes.safeParse({ alteracoes: [{ campo, valor: limites ? limites[1] + 1 : 1 }] })
        .success,
    ).toBe(false);
  });
  it("bloqueia dado antigo, troca de acesso e módulo desligado antes do efeito", async () => {
    const p = await montar("assinar_ia", true);
    mocks.banco.assinatura!.humanos = true;
    await expect(aplicarAjuste(c, p, vi.fn())).rejects.toThrow();
    mocks.telas.mockResolvedValue(new Set());
    await expect(revisarAjuste(c, p, true)).rejects.toThrow();
    await expect(montar("assinar_ia", true)).rejects.toThrow();
    expect(mocks.patch).not.toHaveBeenCalled();
  });
  it("não reproduz dados de assinatura, pergunta ou segredo da conta", async () => {
    const a = await preferencias(c, Object.keys(telasDosAjustes) as Grupo[]);
    expect(JSON.stringify(a)).not.toContain("nao devolver");
  });
  it("não aceita campo estranho, valor redundante, repetição, janela invertida ou espera incompleta", async () => {
    expect(
      pedidoDeAjustes.safeParse({ alteracoes: [{ campo: "role", valor: true }] }).success,
    ).toBe(false);
    await expect(montar("assinar_ia", false)).rejects.toThrow();
    await expect(
      prepararAjustes(c, {
        alteracoes: [
          { campo: "inicio_envios_hora", valor: 10 },
          { campo: "fim_envios_hora", valor: 5 },
        ],
      }),
    ).rejects.toThrow();
    const a = { campo: "assinar_ia", valor: true };
    expect(pedidoDeAjustes.safeParse({ alteracoes: [a, a] }).success).toBe(false);
    mocks.banco.espera = null as unknown as Record<string, unknown>;
    await expect(montar("espera_ativa", true)).rejects.toThrow();
  });
  it("pede papel elevado também na confirmação", async () => {
    const p = await montar("pesquisa_ativa", true);
    mocks.telas.mockRejectedValue(new Error("revogado"));
    await expect(aplicarAjuste(c, p, vi.fn())).rejects.toThrow();
    expect(mocks.telas).toHaveBeenLastCalledWith(c, true);
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
describe("Diagnóstico com escopo", () => {
  it.each(Object.keys(fontes) as (keyof typeof fontes)[])("não abre %s sem tela", async (area) => {
    mocks.telas.mockResolvedValue(new Set());
    expect(await consultarAreas(c, { areas: [area] })).toEqual([
      { area, estado: "sem_acesso_ou_modulo" },
    ]);
  });
  it("rejeita URLs e nomes MCP como operações e não devolve informações privadas", () => {
    for (const nome of ["/api/v1/team", "crm_send_material", "__proto__"])
      expect(consultaDeAreas.safeParse({ areas: [nome] }).success).toBe(false);
    const dados = resumir(
      "provedores",
      [
        {
          status: "valor privado",
          validation_error: "não mostrar",
          api_key_last4: "0000",
          role: "nome privado",
        },
      ],
      { has_more: true, total: 3 },
    );
    expect(dados).toEqual({
      itens_na_consulta: 1,
      total: 3,
      ha_mais: true,
      indicadores_da_amostra: { erro_de_validacao: 1 },
    });
    expect(() => resumir("convites", {}, {})).toThrow();
  });
  it("recusa dados de configuração ou usuários arbitrários em modelos", () => {
    const passo = { titulo: "Ligar", vence_em_dias: 1, prioridade: "high" };
    expect(
      pedidoDeModelos.safeParse({ modelos: [{ nome: "Retorno", passos: [passo] }] }).success,
    ).toBe(true);
    expect(
      pedidoDeModelos.safeParse({
        modelos: [{ nome: "Retorno", passos: [{ ...passo, atribuir_a: "outro" }] }],
      }).success,
    ).toBe(false);
  });
});
