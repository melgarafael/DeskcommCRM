/**
 * A RESPOSTA PRIVADA no editor de automações (#5932) — a perna da tela.
 *
 * O que este arquivo prova:
 *
 *   1. `ACTION_LABELS` nomeia a ação (é de `Object.keys(ACTION_LABELS)` que o
 *      seletor "Adicionar ação" monta a lista — sem a entrada, a ação some);
 *   2. `defaultActionConfig` nasce com a forma que o schema exige;
 *   3. o formulário tem o campo do texto e ele chega à regra pelo `onChange`;
 *   4. o seletor de variáveis NÃO oferece `{{lead.*}}`: o gatilho de comentário
 *      só hidrata o contato, e a prévia usa a mesma política do envio (`vazio`);
 *   5. o que o editor produz passa no `createAutomationRuleSchema` e volta pelo
 *      `updateAutomationRuleSchema` com as palavras-chave e o texto intactos —
 *      "salvar e reabrir" no nível de dados;
 *   6. a ação só é OFERECIDA no gatilho de comentário + capacidade `rede_social`
 *      (lista), e continua fora da paleta do canvas nesta entrega (sem gatilho);
 *   7. a regra antiga que ficou com a ação e trocou de gatilho mostra o aviso
 *      embaixo da ação, mas o salvar é recusado pelo schema.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  ACTION_LABELS,
  acaoOferecida,
  type ActionType,
} from "@/app/app/webhooks/_components/labels";
import { GATILHO_COMENTARIO } from "@/lib/automation/gatilho-do-comentario";
import { createAutomationRuleSchema, updateAutomationRuleSchema } from "@/lib/schemas/webhooks";
import {
  ActionConfigForm,
  defaultActionConfig,
  type ActionItem,
} from "@/app/app/webhooks/_components/ActionConfigForm";

afterEach(() => cleanup());
afterAll(() => vi.restoreAllMocks());

// O Select do Radix (usado por outras ações e pelo seletor) lê captura de
// ponteiro; jsdom não implementa. Sem isto, abrir o popover morre em TypeError.
beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

const TIPO = "reply_private_comment" as unknown as ActionType;

function montar(
  action: ActionItem = defaultActionConfig("reply_private_comment"),
  triggerEvent?: string,
  onChange = vi.fn(),
) {
  function Pai() {
    const [atual, setAtual] = React.useState(action);
    return (
      <ActionConfigForm
        action={atual}
        triggerEvent={triggerEvent}
        onChange={(next) => {
          setAtual(next);
          onChange(next);
        }}
      />
    );
  }
  const utils = render(<Pai />);
  return { ...utils, onChange };
}

function regra(trigger: string, template = "Oi {{primeiro_nome}}, mandei o link.") {
  return {
    name: "Responde quem comentou",
    trigger_event: trigger,
    conditions: [],
    actions: [{ type: "reply_private_comment", config: { template } }],
    trigger_config: trigger === GATILHO_COMENTARIO ? { posts: [], palavras: ["QUERO"] } : {},
  };
}

describe("labels e default", () => {
  it("está no ACTION_LABELS, com a frase que separa do resposta pública", () => {
    expect((Object.keys(ACTION_LABELS) as ActionType[])).toContain(TIPO);
    expect(ACTION_LABELS[TIPO]).toBe("Responder no privado a quem comentou");
  });

  it("defaultActionConfig nasce com template vazio (o schema recusa salvar assim)", () => {
    expect(defaultActionConfig("reply_private_comment")).toEqual({
      type: "reply_private_comment",
      config: { template: "" },
    });
  });
});

describe("o formulário", () => {
  it("mostra o campo do texto, a prévia e a explicação do limite do Instagram", () => {
    montar();
    expect(screen.getByText("Mensagem privada")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Oi {{primeiro_nome}}, mandei o link no seu direct."),
    ).toBeInTheDocument();
    expect(screen.getByText(/uma resposta privada por comentário/i)).toBeInTheDocument();
    expect(screen.getByText(/só existem as variáveis do contato/i)).toBeInTheDocument();
  });

  it("o que a pessoa escreve chega na regra", () => {
    const { onChange } = montar();
    fireEvent.change(
      screen.getByPlaceholderText("Oi {{primeiro_nome}}, mandei o link no seu direct."),
      { target: { value: "Oi {{primeiro_nome}}, segue o link." } },
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "reply_private_comment",
        config: { template: "Oi {{primeiro_nome}}, segue o link." },
      }),
    );
  });

  it("o seletor de variáveis oferece o contato e NÃO oferece o negócio", () => {
    montar();
    fireEvent.click(screen.getByText("Inserir variável"));

    // O contato está lá.
    expect(screen.getByText("{{nome}}")).toBeInTheDocument();
    expect(screen.getByText("{{primeiro_nome}}")).toBeInTheDocument();
    // O curinga do negócio e o título não: o contexto do comentário não os tem.
    expect(screen.queryByText("{{lead.*}}")).toBeNull();
    expect(screen.queryByText("{{lead.title}}")).toBeNull();
    expect(screen.queryByText(/Título do lead/)).toBeNull();
  });

  it("a prévia resolve com o MESMO texto do envio e não promete negócio", () => {
    montar();
    fireEvent.change(
      screen.getByPlaceholderText("Oi {{primeiro_nome}}, mandei o link no seu direct."),
      { target: { value: "Oi {{primeiro_nome}} — {{lead.title}}" } },
    );
    // `primeiro_nome` sai; `lead.title` fica vazio, como sairia na DM.
    expect(screen.getByText(/Oi Ana —\s*$/)).toBeInTheDocument();
    expect(screen.queryByText(/Plano Pro/)).toBeNull();
  });

  it("gatilho errado mostra o aviso embaixo da ação", () => {
    montar(defaultActionConfig("reply_private_comment"), "lead.created");
    expect(
      screen.getByText(/só existe no gatilho de comentário do Instagram/i),
    ).toBeInTheDocument();
  });

  it("gatilho certo não mostra aviso", () => {
    montar(defaultActionConfig("reply_private_comment"), "instagram.comment");
    expect(
      screen.queryByText(/só existe no gatilho de comentário do Instagram/i),
    ).toBeNull();
  });
});

describe("salvar e reabrir", () => {
  it("o editor produz uma regra que passa na criação e na edição, com palavras e texto intactos", () => {
    const criada = createAutomationRuleSchema.safeParse(regra(GATILHO_COMENTARIO));
    expect(criada.success, JSON.stringify(criada.error?.issues)).toBe(true);

    const editada = updateAutomationRuleSchema.safeParse(regra(GATILHO_COMENTARIO));
    expect(editada.success, JSON.stringify(editada.error?.issues)).toBe(true);

    // "Reabrir": o config que voltou do schema é o que o formulário desenha.
    const acao = (criada.data?.actions[0] ?? null) as ActionItem | null;
    expect(acao).toEqual({
      type: "reply_private_comment",
      config: { template: "Oi {{primeiro_nome}}, mandei o link." },
    });
    montar(acao!);
    const campo = screen.getByPlaceholderText(
      "Oi {{primeiro_nome}}, mandei o link no seu direct.",
    ) as HTMLTextAreaElement;
    expect(campo.value).toBe("Oi {{primeiro_nome}}, mandei o link.");
    // O gatilho salvo continua legível: a regra reabre e o formulário acha o texto.
    expect(criada.data?.trigger_config).toEqual({ posts: [], palavras: ["QUERO"] });
  });

  it("a ação no gatilho de lead é recusada na porta, com a frase do recorte", () => {
    const r = createAutomationRuleSchema.safeParse(regra("lead.created"));
    expect(r.success).toBe(false);
    const mensagens = (r.error?.issues ?? []).map((i) => i.message).join(" ");
    expect(mensagens).toContain("só existe no gatilho de comentário");
  });
});

describe("onde a ação é oferecida", () => {
  it("lista: só no comentário + rede_social; canvas sem gatilho não a vê", () => {
    expect(acaoOferecida(TIPO, [], GATILHO_COMENTARIO, ["rede_social"])).toBe(true);
    expect(acaoOferecida(TIPO, [], GATILHO_COMENTARIO, [])).toBe(false);
    expect(acaoOferecida(TIPO, [], "lead.created", ["rede_social"])).toBe(false);
    // A paleta do canvas chama sem gatilho/capacidade nesta entrega.
    expect(acaoOferecida(TIPO, [])).toBe(false);
  });
});