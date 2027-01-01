import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { createMcpServer } from "@/lib/mcp/server";
import { allTools } from "@/lib/mcp/tools";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { CLASSE_DAS_FERRAMENTAS, LEITURAS_DO_CRM_PARA_TRABALHADOR } from "@/lib/mcp/tools/classe-das-ferramentas";
import { RecusaDaAnalise } from "@/lib/trabalhadores/analise/banco";
import { AUTONOMIAS, FUNCOES, OPERACOES } from "@/lib/trabalhadores/contratos";
import { alcancaClientes } from "@/lib/trabalhadores/ferramentas/alcance";
import { FERRAMENTAS_DO_TRABALHADOR, ferramentasPermitidas } from "@/lib/trabalhadores/ferramentas";
import { SERVICOS } from "@/lib/trabalhadores/ferramentas/ligacao";
import type { CtxDoTrabalhador } from "@/lib/trabalhadores/ferramentas/servicos";
import { redigirSaida } from "@/lib/trabalhadores/ferramentas/saida";
import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";

const doModulo = FERRAMENTAS_DO_TRABALHADOR.map((f) => f.name);
const tudo = [...doModulo, ...allTools.map((t) => t.name)];

describe("ferramentas do trabalhador", () => {
  it("nenhuma função, em nenhum nível, recebe escrita do CRM", () => {
    const escritas = new Set(allTools.filter((t) => t.category !== "read").map((t) => t.name));
    expect(escritas.size).toBeGreaterThan(50);
    for (const funcao of FUNCOES) {
      for (const nivel of AUTONOMIAS) {
        expect(ferramentasPermitidas(tudo, [funcao], nivel).filter((n) => escritas.has(n)), `${funcao}/${nivel}`).toEqual([]);
      }
    }
  });

  it("quem contribui com código não usa esta porta", () => {
    expect(ferramentasPermitidas(tudo, ["contribuidor"], 4)).toEqual([]);
  });

  it("nome que ninguém conhece não é oferecido", () => {
    expect(ferramentasPermitidas(["trabalho_ver", "nao_existe"], ["analista"], 4)).toEqual(["trabalho_ver"]);
  });

  it("todas as dezenove têm o serviço ligado", () => {
    expect(doModulo).toHaveLength(19);
    expect(FERRAMENTAS_DO_TRABALHADOR.filter((f) => typeof SERVICOS[f.servico] !== "function").map((f) => f.name)).toEqual([]);
  });

  it("nenhuma leitura do CRM que ele recebe gasta crédito de IA", () => {
    const classe = CLASSE_DAS_FERRAMENTAS as Readonly<Record<string, readonly string[]>>;
    expect([...LEITURAS_DO_CRM_PARA_TRABALHADOR].filter((n) => !classe[n] || classe[n].includes("gasta_credito"))).toEqual([]);
    expect(ferramentasPermitidas(["crm_search_knowledge"], ["treinador"], 4)).toEqual([]);
  });

  it("leitura do CRM ou passa pelo recorte da tarefa, ou é só cadastro da empresa", () => {
    expect([...LEITURAS_DO_CRM_PARA_TRABALHADOR].filter((n) => !alcancaClientes(n)).sort()).toEqual([
      "crm_list_automation_rules", "crm_list_event_types", "crm_list_message_templates", "crm_list_team_members", "crm_search_products",
    ]);
  });

  it("toda operação tem formato para quem vai propor", async () => {
    const ctx = { funcoes: ["treinador", "operador"] } as unknown as CtxDoTrabalhador;
    for (const operacao of OPERACOES) {
      const r = await SERVICOS.verConfiguracao(ctx, { alvo: "operacao", operacao });
      expect(JSON.stringify(r.formato).length, operacao).toBeGreaterThan(60);
    }
    const analista = { funcoes: ["analista"] } as unknown as CtxDoTrabalhador;
    await expect(SERVICOS.verConfiguracao(analista, { alvo: "operacao", operacao: "memoria.anotar" })).rejects.toMatchObject({ codigo: "operacao_fora_da_funcao" });
  });

  it("explica como escrever um número medido", () => {
    for (const nome of ["trabalho_metrica", "trabalho_entregar_analise"]) {
      expect(FERRAMENTAS_DO_TRABALHADOR.find((f) => f.name === nome)!.description).toContain("{{metrica:ID}}");
    }
  });

  it("nenhuma decide, aplica ou desfaz proposta", () => {
    expect(doModulo.filter((n) => /decid|aprov|aplic|revert|desfaz/.test(n))).toEqual([]);
    const pasta = "lib/trabalhadores/ferramentas";
    const fontes = readdirSync(pasta).map((f) => readFileSync(`${pasta}/${f}`, "utf8")).join("\n");
    expect(fontes).toContain("fn_trabalhadores_comentar");
    expect(fontes).not.toMatch(/fn_trabalhadores_(decidir|aprovar|aplicar|pegar_item|fechar_item|reverter)/);
  });

  it("ficam fora do servidor comum e do catálogo do atendimento", () => {
    expect(allTools.filter((t) => t.name.startsWith("trabalho_"))).toEqual([]);
    expect(Object.values(TOOL_CATALOG).filter((t) => t.name.startsWith("trabalho_"))).toEqual([]);
  });

  it("token de execução sem a execução conferida não monta servidor", () => {
    const auth = {
      organizationId: "00000000-0000-4000-8000-00000000000b", role: "manager" as const,
      actor: { type: "api_token" as const, id: "tok", role: "manager" as const }, apiTokenId: "tok",
      scopes: ["aud:mcp", "mcp:read"], execucaoId: "00000000-0000-4000-8000-00000000000c",
    };
    expect(() => createMcpServer(auth, "req-1")).toThrow("execucao_nao_conferida");
  });
});

describe("recusa de qualquer área volta como resultado", () => {
  const delegar = FERRAMENTAS_DO_TRABALHADOR.find((f) => f.name === "trabalho_delegar")!;
  const com = (erro: unknown) => {
    vi.spyOn(SERVICOS, "delegar").mockRejectedValueOnce(erro);
    return delegar.handler({}, { trabalho: {} } as never) as Promise<{ erro: string; mensagem: string; detalhes?: unknown }>;
  };
  it.each([
    ["da análise", new RecusaDaAnalise("sem_grupo", "Frase da análise."), { erro: "sem_grupo", mensagem: "Frase da análise." }],
    ["da proposta", new RecusaDeProposta("conteudo_invalido", { erros: [1] }), { erro: "conteudo_invalido", detalhes: { erros: [1] } }],
    ["do banco", new Error("trabalhadores_fora_do_alcance_da_mae"), { erro: "fora_do_alcance_da_mae", mensagem: expect.stringMatching(/não alcança mais do que a sua/) }],
    ["do banco, com o lugar", new Error("entrega: trabalhadores_tarefa_redigida"), { erro: "tarefa_redigida", mensagem: expect.stringMatching(/apagado/) }],
  ])("%s", async (_de, erro, esperado) => expect(await com(erro)).toMatchObject(esperado));
  it("falha de verdade não vira recusa", async () => {
    await expect(com(new Error('trabalhadores_provas: linha de "Maria" repetida'))).rejects.toThrow("Maria");
  });
});

describe("redigirSaida", () => {
  it("tira o endereço de arquivo de qualquer campo e texto, e deixa o resto", () => {
    const saida = redigirSaida(
      {
        media_url: "https://x.exemplo/a.jpg", nested: [{ avatar_url: "a", signed_url: "b", storage_path: "c", nome: "Ana" }],
        texto: "veja https://x.exemplo/storage/v1/object/sign/m/a.jpg?token=abc e https://loja.exemplo/produto",
        relativo: "/api/v1/messages/123/media",
      },
      false,
    );
    expect(saida).toEqual({
      nested: [{ nome: "Ana" }], texto: "veja [arquivo não incluído] e https://loja.exemplo/produto", relativo: "[arquivo não incluído]",
    });
  });

  it("nas leituras do CRM, tira também o que identifica a pessoa", () => {
    const linha = { id: "1", phone_number: "+5500000000000", email: "a@exemplo.com", cpf: "0" };
    expect(redigirSaida([linha], true)).toEqual([{ id: "1" }]);
    expect(redigirSaida([linha], false)).toEqual([linha]);
  });
});
