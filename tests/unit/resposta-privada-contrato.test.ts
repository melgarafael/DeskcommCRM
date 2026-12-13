import { describe, expect, it } from "vitest";

import { getAction } from "@/lib/automation/actions";
// O motor só tem ações porque `engine.handler` importa este módulo; o teste
// importa o MESMO ponto de entrada, e não o executor isolado.
import "@/lib/automation/actions/register-all";
import { ACTION_LABELS, acaoOferecida, type ActionType } from "@/app/app/webhooks/_components/labels";
import { actionSchema, createAutomationRuleSchema } from "@/lib/schemas/webhooks";

/**
 * O CONTRATO MÍNIMO da ação `reply_private_comment` (#5932) — o primeiro
 * vermelho desta entrega.
 *
 * Ele não importa o módulo do executor (que ainda não existe no vermelho): mede
 * as portas que JÁ existem e que, sem a ação, respondem "não conheço":
 *
 *   1. o registro de ações do motor não tem `reply_private_comment`;
 *   2. o schema da API recusa a ação na regra;
 *   3. o rótulo da ação não existe no editor — e é dele que o seletor "Adicionar
 *      ação" monta a lista;
 *   4. `acaoOferecida` não sabe recortar por gatilho: hoje ela devolve `true`
 *      para qualquer tipo sem módulo, então a ação apareceria até no gatilho de
 *      lead;
 *   5. a regra que usa a ação num gatilho que não é o comentário precisa ser
 *      recusada com a frase do recorte — não com o erro genérico de tipo
 *      desconhecido.
 *
 * O comportamento (uma chamada por comentário, janela de 7 dias, recusas do
 * provedor, contato bloqueado, canal desativado) mora nos testes irmãos, que
 * exercitam o executor depois que ele existe. Este arquivo é o que prova que,
 * ANTES do código, as portas não conheciam a ação.
 */

const TIPO = "reply_private_comment" as unknown as ActionType;
const TIPO_CRU = "reply_private_comment";

function regra(trigger: string, action = { type: TIPO_CRU, config: { template: "Oi {{primeiro_nome}}" } }) {
  return {
    name: "Responder no privado quem comentou",
    trigger_event: trigger,
    conditions: [],
    actions: [action],
    trigger_config: trigger === "instagram.comment" ? { posts: [], palavras: ["QUERO"] } : {},
  };
}

describe("a ação existe nas portas do motor e da API", () => {
  it("o motor registra o executor de reply_private_comment", () => {
    expect(getAction(TIPO_CRU)).toBeDefined();
  });

  it("o schema aceita a ação com o texto de 1 a 1000 caracteres", () => {
    const ok = actionSchema.safeParse({
      type: TIPO_CRU,
      config: { template: "Oi {{primeiro_nome}}, mandei o link no seu direct." },
    });
    expect(ok.success, JSON.stringify(ok.error?.issues)).toBe(true);

    const vazio = actionSchema.safeParse({ type: TIPO_CRU, config: { template: "   " } });
    expect(vazio.success).toBe(false);
  });

  it("a regra do gatilho de comentário com a ação passa no schema de criação", () => {
    const r = createAutomationRuleSchema.safeParse(regra("instagram.comment"));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });
});

describe("a ação aparece no editor com o rótulo e o recorte certos", () => {
  it("ACTION_LABELS nomeia a ação", () => {
    expect(ACTION_LABELS[TIPO]).toBe("Responder no privado a quem comentou");
  });

  it("a lista de ações só a oferece no gatilho de comentário com a rede social ligada", () => {
    const oferece = acaoOferecida as unknown as (
      tipo: string,
      modulos: readonly string[] | undefined,
      gatilho?: string,
      capacidades?: readonly string[],
    ) => boolean;

    expect(oferece(TIPO_CRU, [], "instagram.comment", ["rede_social"])).toBe(true);
    // O gatilho certo sem a capacidade não a oferece: sem conta social não há
    // como o comentário chegar.
    expect(oferece(TIPO_CRU, [], "instagram.comment", [])).toBe(false);
    // Outro gatilho não a oferece.
    expect(oferece(TIPO_CRU, [], "lead.created", ["rede_social"])).toBe(false);
    // O canvas chama sem gatilho/capacidade nesta entrega e não deve vê-la.
    expect(oferece(TIPO_CRU, [])).toBe(false);
  });
});

describe("o gatilho e a ação errados são recusados na porta", () => {
  it("a ação no gatilho de lead é recusada com a frase do recorte", () => {
    const r = createAutomationRuleSchema.safeParse(regra("lead.created"));
    expect(r.success).toBe(false);
    const mensagens = (r.error?.issues ?? []).map((i) => i.message).join(" ");
    expect(mensagens).toContain("só existe no gatilho de comentário");
  });
});

describe("a ação só é aceita como ação direta, não dentro de ai_decide", () => {
  it("createAutomationRuleSchema recusa reply_private_comment em opção de ai_decide", () => {
    const r = createAutomationRuleSchema.safeParse({
      name: "Decisão com DM",
      trigger_event: "instagram.comment",
      conditions: [],
      trigger_config: { posts: [], palavras: ["QUERO"] },
      actions: [
        {
          type: "ai_decide",
          config: {
            custo_de_token: true,
            instrucao: "Escolha a resposta",
            opcoes: [
              {
                id: "a",
                rotulo: "Responder",
                acao: { type: "reply_private_comment", config: { template: "Oi" } },
              },
              { id: "b", rotulo: "Etiquetar", acao: { type: "add_tag", config: { tags: ["x"] } } },
            ],
          },
        },
      ],
    });
    expect(r.success).toBe(false);
    expect((r.error?.issues ?? []).map((i) => i.message).join(" ")).toContain(
      "não pode ficar dentro de uma decisão da IA",
    );
  });
});
