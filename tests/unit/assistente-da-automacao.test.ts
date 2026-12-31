import { describe, expect, it } from "vitest";
import { corpoDoDesenho, desenhoDaRegra } from "@/lib/automation/desenho-da-regra";
import { evaluateConditions } from "@/lib/automation/conditions";
import {
  aplicarEdicaoDaAutomacao,
  conferirEtiquetaPedida,
  desenhoParaModelo,
} from "@/lib/assistente-gerencial/edicao-da-automacao";

describe("edição assistida da automação", () => {
  it("preserva o filtro de etiqueta ao salvar e reabrir a regra proposta", () => {
    const proposta = aplicarEdicaoDaAutomacao(
      "Regra de teste",
      desenhoDaRegra(null),
      {
        operacoes: [
          { tipo: "definir_gatilho", evento: "lead.created" },
          { tipo: "adicionar_acao", acao: { type: "add_tag", config: { tags: ["confirmado"] } } },
          { tipo: "exigir_tag", campo: "contact.tags", tag: "entrada" },
        ],
      },
      null,
    );
    const pedido = "Aplique a etiqueta confirmado apenas a contatos com a etiqueta entrada.";
    expect(() => conferirEtiquetaPedida(pedido, desenhoDaRegra(null))).toThrow(/filtro/);
    expect(() => conferirEtiquetaPedida(pedido, proposta.desenho)).not.toThrow();
    expect(() =>
      conferirEtiquetaPedida(pedido.replace("contatos", "negócios"), proposta.desenho),
    ).toThrow(/filtro/);
    const salva = corpoDoDesenho({ ...proposta, regraGravada: null });
    const reaberta = corpoDoDesenho({
      nome: proposta.nome,
      desenho: desenhoDaRegra(salva),
      regraGravada: salva,
    });
    expect(reaberta.actions).toEqual(salva.actions);
    expect(evaluateConditions(reaberta.conditions, { contact: { tags: ["entrada"] } })).toBe(true);
    expect(evaluateConditions(reaberta.conditions, { contact: { tags: [] } })).toBe(false);
  });
  it("monta um rascunho válido sem salvar ou ativar", () => {
    const resultado = aplicarEdicaoDaAutomacao(
      "",
      desenhoDaRegra(null),
      {
        operacoes: [
          { tipo: "renomear", nome: "Marcar novo lead" },
          { tipo: "definir_gatilho", evento: "lead.created" },
          {
            tipo: "adicionar_acao",
            acao: { type: "add_tag", config: { tags: ["novo"] } },
          },
        ],
      },
      null,
    );
    expect(resultado.nome).toBe("Marcar novo lead");
    expect(resultado.desenho.caixas).toHaveLength(2);
    expect(resultado.desenho.ligacoes).toHaveLength(1);
  });

  it("preserva o webhook local e omite sua configuração da entrada do modelo", () => {
    const desenho = desenhoDaRegra({
      trigger_event: "lead.created",
      trigger_config: {},
      conditions: [],
      actions: [
        {
          type: "call_webhook",
          config: { url: "https://example.test/teste", secret: "segredo-ficticio" },
        },
      ],
    });
    desenho.caixas.push({
      id: "decisao", type: "acao", position: { x: 100, y: 300 },
      data: { kind: "acao", acao: { type: "ai_decide", config: { opcoes: [{ acao: {
        type: "call_webhook", config: { secret: "segredo-ficticio" },
      } }] } } },
    });
    expect(JSON.stringify(desenhoParaModelo(desenho))).not.toMatch(/segredo-ficticio|example.test/);
    expect(JSON.stringify(desenho)).toContain("segredo-ficticio");
  });

  it("rejeita ação desconhecida e preserva a entrada", () => {
    const inicial = desenhoDaRegra(null);
    expect(() =>
      aplicarEdicaoDaAutomacao(
        "",
        inicial,
        {
          operacoes: [
            {
              tipo: "adicionar_acao",
              acao: { type: "acao_inexistente", config: {} } as never,
            },
          ],
        },
        null,
      ),
    ).toThrow();
    expect(inicial.caixas).toHaveLength(1);
  });

  it("resolve o canal único no servidor sem expor o UUID ao modelo", () => {
    const resultado = aplicarEdicaoDaAutomacao(
      "Boas-vindas",
      desenhoDaRegra(null),
      {
        operacoes: [
          { tipo: "definir_gatilho", evento: "lead.created" },
          {
            tipo: "adicionar_mensagem_no_canal_unico",
            template: "Olá! Que bom ter você por aqui.",
          },
        ],
      },
      null,
      "pt-BR",
      { canalUnicoId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    );
    expect(resultado.desenho.caixas[1]?.data).toMatchObject({
      kind: "acao",
      acao: {
        type: "send_whatsapp_message",
        config: { channel_session_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      },
    });
  });
});
