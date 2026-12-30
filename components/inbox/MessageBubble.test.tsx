/**
 * O balão diz de quem saiu a mensagem.
 *
 * `external_device` é a resposta dada pelo WhatsApp do CELULAR (fora do CRM) —
 * antes ela chegava à bolha sem rótulo, indistinguível do que foi digitado no
 * CRM. Este teste prende cada valor de `sent_via` ao rótulo certo, mais o caso
 * que NÃO leva rótulo (mensagem recebida).
 *
 * `sent_via='user'` não diz QUAL humano digitou — só que um humano digitou. Por
 * isso "Você" depende de duas pontas: `viewerUserId` (quem lê) e
 * `sent_by_user_id` (quem enviou). Faltando qualquer uma, o rótulo é
 * "Atendente"; os casos abaixo prendem as três combinações (sou eu, é o colega,
 * não se sabe).
 *
 * Não há caso para `'automation'`: nenhum emissor grava esse valor, e o
 * componente deixou de nomeá-lo. Quem guarda essa propriedade — nas duas
 * direções — é tests/unit/rotulo-de-origem-tem-emissor.test.ts.
 *
 * Sem provider de idioma o `t()` degrada para a chave (pt-BR), então o texto
 * esperado é o português — o espanhol é coberto por i18n-espanhol-cobre-a-tela.
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { MessageBubble } from "./MessageBubble";
import type { Message } from "@/lib/types/messaging";
import { ApiError } from "@/lib/api/types";

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "org1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "text",
    direction: "outbound",
    status: "sent",
    ack: null,
    error_code: null,
    error_message: null,
    body: "corpo da mensagem",
    media_url: null,
    media_mime: null,
    media_size_bytes: null,
    media_storage_path: null,
    sent_via: "user",
    sent_by_user_id: null,
    sent_at: "2026-09-08T12:00:00.000Z",
    delivered_at: null,
    read_at: null,
    metadata: {},
    edited_at: null,
    revoked_at: null,
    reply_to_message_id: null,
    created_at: "2026-09-08T12:00:00.000Z",
    ...over,
  };
}

describe("MessageBubble — ações sobre mensagem própria", () => {
  it("edita texto recente e confirma a exclusão para todos", async () => {
    const user = userEvent.setup();
    const onEditar = vi.fn(async () => undefined);
    const onApagar = vi.fn(async () => undefined);
    render(<MessageBubble message={msg({
      external_id: "ABC", sent_by_user_id: "usuario-1", sent_at: new Date().toISOString(),
    })} viewerUserId="usuario-1" onEditar={onEditar} onApagar={onApagar} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar mensagem" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Editar mensagem" }), { target: { value: "novo texto" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onEditar).toHaveBeenCalledWith("novo texto"));
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Apagar para todos" }));
    expect(screen.getByText("O WhatsApp tentará remover esta mensagem também para o cliente.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Apagar para todos" }).at(-1)!);
    await waitFor(() => expect(onApagar).toHaveBeenCalledOnce());
  });

  it("ocultar no CRM não promete WhatsApp — a conversa pode ser do Instagram ou do Facebook", async () => {
    // "Ocultar" aparece em todo canal (ao contrário de "Apagar para todos", que
    // só existe onde o canal altera a mensagem enviada). O aviso dizia "continua
    // no WhatsApp do cliente" também no direct do Instagram.
    const user = userEvent.setup();
    const onOcultar = vi.fn(async () => undefined);
    render(<MessageBubble message={msg({ direction: "inbound", sent_via: "external_device" })} onOcultar={onOcultar} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Ocultar no CRM" }));
    const aviso = screen.getByText(/A mensagem continua na conversa do cliente/);
    expect(aviso.textContent).not.toMatch(/whatsapp/i);
    fireEvent.click(screen.getAllByRole("button", { name: "Ocultar no CRM" }).at(-1)!);
    await waitFor(() => expect(onOcultar).toHaveBeenCalledOnce());
  });

  it("salva com Enter, preserva Shift+Enter e evita envio duplicado", async () => {
    const user = userEvent.setup();
    const onEditar = vi.fn(async () => undefined);
    render(<MessageBubble message={msg({ external_id: "ABC", sent_at: new Date().toISOString() })}
      onEditar={onEditar} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar mensagem" }));
    const campo = screen.getByRole("textbox", { name: "Editar mensagem" });
    fireEvent.change(campo, { target: { value: "primeira linha\nsegunda linha" } });
    fireEvent.keyDown(campo, { key: "Enter", shiftKey: true });
    expect(onEditar).not.toHaveBeenCalled();
    fireEvent.keyDown(campo, { key: "Enter" });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(onEditar).toHaveBeenCalledOnce());
    expect(onEditar).toHaveBeenCalledWith("primeira linha\nsegunda linha");
  });

  it("rola até os controles quando abre a edição da última mensagem", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      render(<MessageBubble message={msg({ external_id: "ABC", sent_at: new Date().toISOString() })}
        onEditar={vi.fn(async () => undefined)} />);
      await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar mensagem" }));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth", block: "nearest", inline: "nearest",
      }));
      expect(screen.getByRole("textbox", { name: "Editar mensagem" })).toHaveFocus();
      expect(screen.getByRole("button", { name: "Salvar" })).toBeInTheDocument();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("não oferece editar mensagem antiga nem apagar mensagem recebida", async () => {
    const user = userEvent.setup();
    const onEditar = vi.fn(async () => undefined);
    const onApagar = vi.fn(async () => undefined);
    const { rerender } = render(<MessageBubble message={msg({ external_id: "ABC" })}
      onEditar={onEditar} onApagar={onApagar} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    expect(screen.queryByRole("menuitem", { name: "Editar mensagem" })).not.toBeInTheDocument();
    rerender(<MessageBubble message={msg({ external_id: "ABC", direction: "inbound" })}
      onEditar={onEditar} onApagar={onApagar} />);
    expect(screen.queryByRole("button", { name: "Opções da mensagem" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Apagar para todos" })).not.toBeInTheDocument();
  });

  // Relato de 09/11/2026: o menu da foto e do PDF não tinha "Baixar".
  it("[DISCRIMINA] mídia recebida tem 'Baixar' no menu, pelo ?baixar=1", async () => {
    const user = userEvent.setup();
    render(<MessageBubble message={msg({
      direction: "inbound", type: "image", body: null,
      media_mime: "image/jpeg", media_storage_path: "org1/c1/m1.jpg",
    })} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    const item = await screen.findByRole("menuitem", { name: "Baixar" });
    expect(item).toHaveAttribute("href", "/api/v1/messages/m1/media?baixar=1");
  });

  it("texto não ganha 'Baixar', e mídia apagada também não", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MessageBubble message={msg({ external_id: "ABC" })}
      onResponder={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    expect(screen.queryByRole("menuitem", { name: "Baixar" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    rerender(<MessageBubble message={msg({
      direction: "inbound", type: "image", body: null, media_mime: "image/jpeg",
      media_storage_path: "org1/c1/m1.jpg", revoked_at: "2026-09-08T12:01:00.000Z",
    })} />);
    expect(screen.queryByRole("menuitem", { name: "Baixar" })).not.toBeInTheDocument();
  });

  it("apagada pelo ATENDENTE: cinza, recolhida por padrão e 'ver' revela o texto só no CRM", async () => {
    const user = userEvent.setup();
    render(<MessageBubble message={msg({ revoked_at: "2026-09-24T11:00:00Z", body: "valor combinado" })} />);
    const classes = screen.getByTestId("message-bubble").className;
    // Cinza: a apagada sai das cores da direção — `bg-primary` é o envio vivo.
    expect(classes).toContain("bg-muted/60");
    expect(classes).not.toContain("bg-primary");
    // Recolhida por padrão: o conteúdo não fica em destaque na conversa.
    expect(screen.queryByText("valor combinado")).not.toBeInTheDocument();
    expect(screen.queryByText("Visível só aqui no CRM")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mensagem apagada · ver" }));
    expect(screen.getByText("Esta mensagem foi apagada pelo atendente")).toBeInTheDocument();
    expect(screen.getByText("valor combinado")).toBeInTheDocument();
    expect(screen.getByText("Visível só aqui no CRM")).toBeInTheDocument();
  });

  it("apagada pelo CONTATO: cinza, diz quem apagou e NÃO mostra o texto", () => {
    render(<MessageBubble message={msg({ direction: "inbound", revoked_at: "2026-09-24T11:00:00Z", body: "texto do cliente" })} />);
    expect(screen.getByText("Esta mensagem foi apagada pelo contato")).toBeInTheDocument();
    expect(screen.queryByText("texto do cliente")).not.toBeInTheDocument();
    expect(screen.queryByText("Visível só aqui no CRM")).not.toBeInTheDocument();
    expect(screen.getByTestId("message-bubble").className).toContain("bg-muted/60");
  });

  // #4500: o servidor só manda `texto_retido` quando há corpo guardado E a
  // empresa autorizou algum perfil. Sem o sinal, o botão não existe — senão toda
  // instalação ganharia um botão que sempre nega e audita cada clique.
  it("apagada pelo CONTATO sem o sinal de texto retido: nenhum botão de revelar", () => {
    render(<MessageBubble message={msg({ direction: "inbound", revoked_at: "2026-09-24T11:00:00Z", body: null })} />);
    expect(screen.getByText("Esta mensagem foi apagada pelo contato")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver texto retido" })).not.toBeInTheDocument();
  });

  it("apagada pelo CONTATO com o sinal de texto retido: o botão aparece", () => {
    render(<MessageBubble message={msg({ direction: "inbound", revoked_at: "2026-09-24T11:00:00Z", body: null, texto_retido: true })} />);
    expect(screen.getByRole("button", { name: "Ver texto retido" })).toBeInTheDocument();
  });

  it("põe o menu dentro da bolha sem ocupar uma coluna ao lado", () => {
    const { container } = render(<MessageBubble message={msg({ external_id: "ABC" })} onApagar={vi.fn(async () => undefined)} />);
    const bolha = screen.getByTestId("message-bubble");
    expect(bolha).toContainElement(screen.getByRole("button", { name: "Opções da mensagem" }));
    expect(container.firstElementChild?.children).toHaveLength(1);
  });
});

describe("MessageBubble — ocultação local de recebida", () => {
  it("oculta corpo e citação, com restauração disponível ao gestor", async () => {
    const user = userEvent.setup();
    const onOcultar = vi.fn(async () => undefined);
    const onRestaurar = vi.fn(async () => undefined);
    const recebida = msg({ direction: "inbound", body: "segredo do cliente" });
    const { rerender } = render(<MessageBubble message={recebida} onOcultar={onOcultar} onRestaurar={onRestaurar} />);
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Ocultar no CRM" }));
    expect(screen.getByText(/continua na conversa do cliente/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Ocultar no CRM" }).at(-1)!);
    await waitFor(() => expect(onOcultar).toHaveBeenCalledOnce());
    rerender(<MessageBubble message={{ ...recebida, metadata: { crm_hidden_at: "2026-09-24T12:00:00Z" } }}
      onOcultar={onOcultar} onRestaurar={onRestaurar} />);
    expect(screen.queryByText("segredo do cliente")).not.toBeInTheDocument();
    expect(screen.getByText("Mensagem ocultada no CRM")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
    await user.click(await screen.findByRole("menuitem", { name: "Restaurar no CRM" }));
    await waitFor(() => expect(onRestaurar).toHaveBeenCalledOnce());
  });
});

describe("MessageBubble — rótulo de origem", () => {
  it("resposta pelo celular (external_device) mostra 'Celular'", () => {
    render(<MessageBubble message={msg({ sent_via: "external_device" })} />);
    expect(screen.getByText("Celular")).toBeInTheDocument();
  });

  it("automação tem rótulo próprio — o motor passou a gravar esse valor (#652)", () => {
    // Até a #652 ninguém carimbava `'automation'` — tudo que não era pessoa saía
    // `'ai'` —, e este caso prendia o rótulo AUSENTE: a tela não podia oferecer
    // uma distinção que o motor não fazia. Com o carimbo em `origemDaMensagem`,
    // o rótulo ganhou emissor e o caso inverte de lado. O par continua vigiado
    // nas duas direções por tests/unit/rotulo-de-origem-tem-emissor.test.ts.
    render(<MessageBubble message={msg({ sent_via: "automation" })} />);
    expect(screen.getByText("Automação")).toBeInTheDocument();
  });

  it("digitada no CRM por QUEM ESTÁ LENDO mostra 'Você'", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "user", sent_by_user_id: "u-eu" })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Você")).toBeInTheDocument();
  });

  it("digitada no CRM pelo COLEGA mostra 'Atendente', nunca 'Você'", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "user", sent_by_user_id: "u-colega" })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente")).toBeInTheDocument();
    expect(screen.queryByText("Você")).not.toBeInTheDocument();
  });

  it("sem emissor gravado (sent_by_user_id nulo) mostra 'Atendente'", () => {
    // Os dois nulos se equivalem em `===`. Sem a guarda de `viewerUserId != null`
    // este caso voltaria a dizer "Você" para uma mensagem de dono desconhecido.
    render(<MessageBubble message={msg({ sent_via: "user", sent_by_user_id: null })} />);
    expect(screen.getByText("Atendente")).toBeInTheDocument();
    expect(screen.queryByText("Você")).not.toBeInTheDocument();
  });

  it("crm (o DEFAULT da coluna) segue a mesma regra de 'user'", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "crm", sent_by_user_id: "u-eu" })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Você")).toBeInTheDocument();
  });

  // ─── #4031: o NOME de quem da equipe enviou ────────────────────────────────
  //
  // O caso real: um gestor abre a conversa em que DUAS consultoras falaram e
  // não sabe quem prometeu o quê. `sent_via='user'` só dizia "um humano, pelo
  // CRM"; o nome agora vem no payload (`sent_by_user_name`), resolvido uma vez
  // por página — o balão segue sem fazer consulta.
  it("#4031: mensagem do colega mostra 'Atendente · <primeiro nome>'", () => {
    render(
      <MessageBubble
        message={msg({
          sent_via: "user",
          sent_by_user_id: "u-andreia",
          sent_by_user_name: "Andreia Cristina de Souza",
        })}
        viewerUserId="u-eu"
      />,
    );
    // Só o primeiro nome: o balão é estreito, e o sobrenome não distingue
    // ninguém numa equipe de duas pessoas.
    expect(screen.getByText("Atendente · Andreia")).toBeInTheDocument();
    expect(screen.queryByText(/Cristina/)).not.toBeInTheDocument();
  });

  it("#4031: duas pessoas da equipe na MESMA conversa saem com nomes distintos", () => {
    const { unmount } = render(
      <MessageBubble
        message={msg({
          id: "m-andreia",
          sent_via: "user",
          sent_by_user_id: "u-andreia",
          sent_by_user_name: "Andreia",
        })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente · Andreia")).toBeInTheDocument();
    unmount();
    render(
      <MessageBubble
        message={msg({
          id: "m-thamyres",
          sent_via: "user",
          sent_by_user_id: "u-thamyres",
          sent_by_user_name: "Thamyres",
        })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente · Thamyres")).toBeInTheDocument();
  });

  it("#4031: o AUTOR continua vendo 'Você' — o próprio nome não aparece", () => {
    render(
      <MessageBubble
        message={msg({
          sent_via: "user",
          sent_by_user_id: "u-eu",
          sent_by_user_name: "Marcos Vinicius",
        })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Você")).toBeInTheDocument();
    expect(screen.queryByText(/Marcos/)).not.toBeInTheDocument();
  });

  it("#4031: sem nome no payload (linha antiga, lookup caído) o rótulo é só 'Atendente'", () => {
    // O nome é cortesia; `sent_by_user_id` é a verdade. Sem ele o balão não
    // pode quebrar nem inventar identidade.
    render(
      <MessageBubble
        message={msg({ sent_via: "user", sent_by_user_id: "u-andreia", sent_by_user_name: null })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente")).toBeInTheDocument();
  });

  it("#4031: nome em branco cai no mesmo 'Atendente', sem ' · ' pendurado", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "user", sent_by_user_id: "u-andreia", sent_by_user_name: "   " })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente")).toBeInTheDocument();
    expect(screen.queryByText(/Atendente ·\s*$/)).not.toBeInTheDocument();
  });

  it("#4031: sent_by_user_id nulo com nome no payload NÃO vira nome de atendente", () => {
    // Não existe linha de `messages` com nome e sem id; se existir, é dado
    // inconsistente e o rótulo não afirma identidade nenhuma.
    render(
      <MessageBubble
        message={msg({ sent_via: "user", sent_by_user_id: null, sent_by_user_name: "Andreia" })}
        viewerUserId="u-eu"
      />,
    );
    expect(screen.getByText("Atendente")).toBeInTheDocument();
    expect(screen.queryByText(/Andreia/)).not.toBeInTheDocument();
  });

  it("#4031: nome comprido não estoura o balão — primeiro nome + corte por classe", () => {
    // jsdom não mede layout: a prova aqui é de ESTRUTURA (o texto é o primeiro
    // nome, e ele mora num `truncate`), não de pixel.
    render(
      <MessageBubble
        message={msg({
          sent_via: "user",
          sent_by_user_id: "u-longo",
          sent_by_user_name: "Maximiliano Bartholomeu da Conceição Albuquerque Nascimento",
        })}
        viewerUserId="u-eu"
      />,
    );
    const rotulo = screen.getByText("Atendente · Maximiliano");
    expect(rotulo).toBeInTheDocument();
    expect(screen.queryByText(/Albuquerque/)).not.toBeInTheDocument();
    expect(rotulo).toHaveClass("truncate");
  });

  it("#4031: recebida do cliente NÃO ganha rótulo de atendente, mesmo com nome no payload", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          sent_via: "user",
          sent_by_user_id: "u-andreia",
          sent_by_user_name: "Andreia",
        })}
      />,
    );
    expect(screen.queryByText(/Atendente/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Andreia/)).not.toBeInTheDocument();
  });

  it("#4031: a IA continua 'IA · Clara' — a equipe ganhou nome, a máquina não perdeu", () => {
    render(
      <MessageBubble message={msg({ sent_via: "ai", metadata: { ai_actor_name: "Clara" } })} />,
    );
    expect(screen.getByText("IA · Clara")).toBeInTheDocument();
  });

  it("IA continua mostrando 'IA' (comportamento preservado)", () => {
    render(<MessageBubble message={msg({ sent_via: "ai" })} />);
    expect(screen.getByText("IA")).toBeInTheDocument();
  });

  it("#3649: IA com o nome do agente gravado mostra 'IA · <nome>'", () => {
    render(<MessageBubble message={msg({ sent_via: "ai", metadata: { ai_actor_name: " Bia da Locação " } })} />);
    expect(screen.getByText("IA · Bia da Locação")).toBeInTheDocument();
  });

  it("#3649: só `ai_actor_name` vale — apelido em metadata é entrada do cliente e não vira nome", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "ai", metadata: { agent_name: "Forjado", ai_agent_name: "Forjado" } })}
      />,
    );
    expect(screen.getByText("IA")).toBeInTheDocument();
    expect(screen.queryByText(/Forjado/)).not.toBeInTheDocument();
  });

  it("mensagem recebida (inbound) não leva rótulo de origem", () => {
    render(
      <MessageBubble message={msg({ sent_via: "external_device", direction: "inbound" })} />,
    );
    expect(screen.queryByText("Celular")).not.toBeInTheDocument();
  });

  it("system sem nome de token leva 'Integração' — a integração respondeu, mas não foi a IA", () => {
    // Antes este caso exigia o CONTRÁRIO ("não inventa rótulo"), e estava certo
    // enquanto nenhuma linha gravava `system`. Desde a #866 o envio por token
    // grava esse valor: sem o ramo, a bolha voltava a omitir a autoria de quem
    // falou — e a tela lia como se tudo tivesse saído do CRM.
    //
    // #5160: o rótulo deixou de ser "Sistema" (que não dizia QUAL sistema).
    // Sem nome gravado na linha — token antigo, revogado, leitura caída —, fica
    // "Integração", que é o que `sent_via='system'` garante.
    render(<MessageBubble message={msg({ sent_via: "system" })} />);
    expect(screen.getByText("Integração")).toBeInTheDocument();
    expect(screen.queryByText("Sistema")).not.toBeInTheDocument();
    expect(screen.queryByText("IA")).not.toBeInTheDocument();
  });

  it("#5160: system com o nome do token gravado mostra 'Integração · <nome>'", () => {
    render(
      <MessageBubble
        message={msg({ sent_via: "system", metadata: { integration_actor_name: "ERP Externo" } })}
      />,
    );
    expect(screen.getByText("Integração · ERP Externo")).toBeInTheDocument();
  });

  it("#5160: só `integration_actor_name` vale — apelido em metadata não vira nome", () => {
    // O nome é escrito pelo HANDLER com a linha de `api_tokens`; metadata é
    // entrada do cliente. Um token que mandasse o próprio nome no corpo não
    // pode escolher como a chamada aparece na conversa (mesma lei do #3649).
    render(
      <MessageBubble
        message={msg({
          sent_via: "system",
          metadata: { agent_name: "Forjado", token_name: "Forjado", sender_name: "Forjado" },
        })}
      />,
    );
    expect(screen.getByText("Integração")).toBeInTheDocument();
    expect(screen.queryByText(/Forjado/)).not.toBeInTheDocument();
  });

  it("em nome de (#1613) nomeia a PESSOA e a integração, em vez de 'Sistema'", () => {
    // O token é da organização, mas quem decidiu o envio foi uma pessoa no
    // outro sistema (#1613). Os nomes vêm GRAVADOS em
    // `metadata.sent_on_behalf` porque o balão não faz join: sem a coluna e
    // sem os nomes na linha, este caso não teria o que mostrar.
    render(
      <MessageBubble
        message={msg({
          sent_via: "system",
          sent_on_behalf_of_user_id: "pessoa-1",
          metadata: {
            sent_on_behalf: {
              user_id: "pessoa-1",
              user_name: "Fulano da Silva",
              token_name: "ERP Externo",
            },
          },
        })}
      />,
    );
    expect(screen.getByText("Fulano da Silva · via ERP Externo")).toBeInTheDocument();
    expect(screen.queryByText("Sistema")).not.toBeInTheDocument();
  });

  it("em nome de sem nome de token não promete a integração que não se sabe", () => {
    render(
      <MessageBubble
        message={msg({
          sent_via: "system",
          sent_on_behalf_of_user_id: "pessoa-1",
          metadata: { sent_on_behalf: { user_id: "pessoa-1", user_name: "Fulano", token_name: null } },
        })}
      />,
    );
    expect(screen.getByText("Fulano")).toBeInTheDocument();
  });
});

describe("MessageBubble — contenção de layout e quebra de palavras (#1451)", () => {
  it("texto longo sem espaços (ex: chave Pix) tem quebra forçada wrap-anywhere e bolha tem min-w-0", () => {
    const pixLongo =
      "00020126580014br.gov.bcb.pix0136a1b2c3d4-e5f6-7890-abcd-ef1234567890520400005303986540510.005802BR5913TESTE TESTE6008BRASILIA62070503***6304ABCD";
    const { container } = render(<MessageBubble message={msg({ body: pixLongo })} />);

    const p = screen.getByText(pixLongo);
    expect(p).toBeInTheDocument();
    expect(p.className).toContain("wrap-anywhere");
    // O Tailwind 4 gera `.break-words` (overflow-wrap: break-word) DEPOIS da
    // classe arbitrária `[overflow-wrap:anywhere]`, com a mesma especificidade:
    // juntas, vence o break-word e a quebra forçada fica sem efeito.
    expect(p.className).not.toContain("break-words");

    const bolha = p.closest(".max-w-\\[75\\%\\]");
    expect(bolha).not.toBeNull();
    expect(bolha?.className).toContain("min-w-0");

    const linha = container.firstElementChild as HTMLElement;
    expect(linha.className).toContain("min-w-0");
  });
});
describe("pino compartilhado pelo cliente", () => {
  it("vira cartão que abre o mapa, no lugar do link cru", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          sent_via: "external_device",
          type: "location",
          body: "📍 https://maps.google.com/?q=-25.33,-57.54",
          metadata: { location: { latitude: -25.33, longitude: -57.54 } },
        })}
      />,
    );
    const link = screen.getByRole("link", { name: /Abrir no mapa/ });
    expect(link.getAttribute("href")).toBe("https://maps.google.com/?q=-25.33,-57.54");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.queryByText("📍 https://maps.google.com/?q=-25.33,-57.54")).toBeNull();
  });

  it("sem coordenadas, o corpo aparece como sempre", () => {
    render(<MessageBubble message={msg({ direction: "inbound", type: "location", body: "📍 Location" })} />);
    expect(screen.getByText("📍 Location")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Abrir no mapa/ })).toBeNull();
  });
});

it("citação de contato compartilhado mostra o nome em vez do vCard bruto", () => {
  const vcard = "BEGIN:VCARD\nFN:Rafa Baldin\nTEL;type=CELL:+5511999999999\nEND:VCARD";
  render(<MessageBubble message={msg({ body: "Resposta" })} citada={msg({ id: "c2", type: "contact", body: vcard })} />);
  expect(screen.getByText("Rafa Baldin")).toBeInTheDocument();
  expect(screen.queryByText(/BEGIN:VCARD/)).toBeNull();
});

/**
 * O remetente de GRUPO, acima do balão recebido.
 *
 * `metadata.group_sender` só é lido por `lerRemetenteDeGrupo`
 * (`lib/messaging/remetente-de-grupo.ts`, Task 2) — este arquivo não conhece o
 * formato bruto, só o resultado da leitura. Sem o nome de quem mandou, uma
 * conversa de grupo lida no CRM mostra toda mensagem como se fosse da mesma
 * pessoa, e é exatamente o WhatsApp que não faz essa confusão.
 */
describe("MessageBubble — remetente de grupo", () => {
  it("mensagem de grupo mostra quem mandou acima do balão", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "bom dia",
          metadata: { group_sender: { name: "Maria", phone: "+5521999990000", lid: null } },
        })}
      />,
    );
    expect(screen.getByText("Maria · +5521999990000")).toBeInTheDocument();
  });

  it("mensagem individual não mostra remetente", () => {
    render(
      <MessageBubble message={msg({ direction: "inbound", body: "bom dia", metadata: {} })} />,
    );
    expect(screen.queryByText(/·/)).toBeNull();
  });

  it("mensagem outbound não mostra remetente de grupo mesmo com metadata presente", () => {
    // `lerRemetenteDeGrupo` só é chamado para `inbound` no componente — uma
    // mensagem que ESTE CRM mandou não tem "quem mandou" a descobrir.
    render(
      <MessageBubble
        message={msg({
          direction: "outbound",
          body: "bom dia",
          metadata: { group_sender: { name: "Maria", phone: "+5521999990000", lid: null } },
        })}
      />,
    );
    expect(screen.queryByText("Maria · +5521999990000")).toBeNull();
  });
});

/**
 * A edição segue a mesma lei do composer no celular (F2): a tecla de retorno
 * do teclado virtual quebra linha, e quem salva é o botão. Ctrl/Cmd+Enter
 * salva sempre.
 */
describe("MessageBubble — editar pelo toque (F2)", () => {
  it("ponteiro grosso: Enter quebra linha; Ctrl+Enter salva", async () => {
    vi.stubGlobal(
      "matchMedia",
      (q: string) => ({ matches: q.includes("coarse"), media: q }) as MediaQueryList,
    );
    try {
      const user = userEvent.setup();
      const onEditar = vi.fn(async () => undefined);
      render(<MessageBubble message={msg({ external_id: "ABC", sent_at: new Date().toISOString() })}
        onEditar={onEditar} />);
      await user.click(screen.getByRole("button", { name: "Opções da mensagem" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar mensagem" }));
      const campo = screen.getByRole("textbox", { name: "Editar mensagem" });
      expect(campo.className).toContain("text-base");
      fireEvent.change(campo, { target: { value: "linha" } });
      expect(fireEvent.keyDown(campo, { key: "Enter" })).toBe(true);
      expect(onEditar).not.toHaveBeenCalled();
      fireEvent.keyDown(campo, { key: "Enter", ctrlKey: true });
      await waitFor(() => expect(onEditar).toHaveBeenCalledOnce());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("MessageBubble — mensagem que falhou", () => {
  const agora = () => new Date().toISOString();

  it("diz o motivo à vista e oferece tentar de novo quando nada saiu", async () => {
    const onReenviar = vi.fn(async () => undefined);
    render(<MessageBubble message={msg({
      status: "failed", error_code: "storage_sign_failed", sent_by_user_id: "eu", updated_at: agora(),
    })} viewerUserId="eu" onReenviar={onReenviar} />);
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent("Não conseguimos preparar o arquivo para envio.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(onReenviar).toHaveBeenCalledWith(false));
  });

  it("o texto cru do canal não aparece na linha visível", () => {
    render(<MessageBubble message={msg({
      status: "failed", error_code: "canal_x_error", error_message: "fetch failed http://servico-interno:3000/api/sendText",
      sent_by_user_id: "eu",
    })} viewerUserId="eu" />);
    expect(screen.getByTestId("motivo-da-falha")).not.toHaveTextContent("http");
    expect(document.body.textContent).not.toContain("http://servico-interno");
  });

  // O tooltip do selo "Falhou" conta a MESMA frase da linha visível — antes
  // ele mostrava o `error_message` cru. Sabotagem: pôr o `error_message` do
  // transporte à frente da frase do código deixa este caso VERMELHO.
  it("o tooltip do 'Falhou' diz a mesma frase da linha, sem o texto cru", async () => {
    render(<MessageBubble message={msg({
      status: "failed", error_code: "channel_session_not_working",
      error_message: "fetch failed http://servico-interno:3000/api/sendText",
    })} />);
    fireEvent.focus(screen.getByText("Falhou"));
    const dica = await screen.findByRole("tooltip");
    const frase = "O número escolhido não está conectado no momento.";
    expect(dica).toHaveTextContent(frase);
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent(frase);
    expect(document.body.textContent).not.toContain("servico-interno");
  });

  it("código sem frase + texto cru: a genérica no tooltip e na linha, sem o endereço", async () => {
    render(<MessageBubble message={msg({
      status: "failed", error_code: "canal_x_error",
      error_message: "fetch failed http://servico-interno:3000/api/sendText",
    })} />);
    fireEvent.focus(screen.getByText("Falhou"));
    const dica = await screen.findByRole("tooltip");
    expect(dica).toHaveTextContent("Não foi possível enviar esta mensagem.");
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent("Não foi possível enviar esta mensagem.");
    expect(document.body.textContent).not.toContain("servico-interno");
  });

  it.each([
    ["pre_go_live", "Envio automático bloqueado pelo modo de teste do canal."],
    ["org_suspensa", "Envio automático bloqueado: a organização está suspensa."],
    ["channel_archived", "Este número foi excluído da Central de Conexões."],
  ])("frase nossa gravada no envio (%s) aparece no tooltip e na linha", async (error_code, frase) => {
    render(<MessageBubble message={msg({ status: "failed", error_code, error_message: frase })} />);
    fireEvent.focus(screen.getByText("Falhou"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(frase);
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent(frase);
    expect(document.body.textContent).not.toContain("automação");
  });

  it("código sem frase cai na frase genérica", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "codigo_novo" })} />);
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent("Não foi possível enviar esta mensagem.");
  });

  it("quando pode ter chegado, o toque abre a confirmação antes de enviar", async () => {
    const onReenviar = vi.fn(async () => undefined);
    render(<MessageBubble message={msg({
      status: "failed", error_code: "send_timeout", sent_by_user_id: "eu",
    })} viewerUserId="eu" onReenviar={onReenviar} />);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Confira no WhatsApp do cliente antes de enviar de novo/)).toBeInTheDocument();
    expect(onReenviar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar de novo" }));
    await waitFor(() => expect(onReenviar).toHaveBeenCalledWith(true));
  });

  it("mensagem de pessoa parada sem conexão diz que NÃO foi enviada, e oferece tentar de novo", () => {
    // Ninguém reenvia a mensagem do atendente quando o número volta: "Aguardando"
    // seria uma promessa que não se cumpre.
    render(<MessageBubble message={msg({
      status: "queued", sent_via: "user", sent_by_user_id: "eu", updated_at: agora(),
      metadata: { queued_reason: "channel_session_not_working" },
    })} viewerUserId="eu" onReenviar={vi.fn(async () => undefined)} />);
    expect(screen.getByText("Não enviada — sem conexão")).toBeInTheDocument();
    expect(screen.queryByText("Aguardando conexão")).toBeNull();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("parada por falta de conexão da IA diz 'Aguardando conexão'; o envio normal não", () => {
    const { unmount } = render(<MessageBubble message={msg({
      status: "queued", sent_via: "ai", metadata: { queued_reason: "channel_session_not_working" },
    })} />);
    expect(screen.getByText("Aguardando conexão")).toBeInTheDocument();
    unmount();
    render(<MessageBubble message={msg({ status: "queued", metadata: { _optimistic: true }, updated_at: agora() })}
      viewerUserId="eu" onReenviar={vi.fn(async () => undefined)} />);
    expect(screen.queryByText("Aguardando conexão")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("se a rota pede confirmação onde a bolha viu 'nada saiu', a confirmação abre", async () => {
    const onReenviar = vi.fn(async () => {
      throw new ApiError(409, "confirmacao_necessaria", undefined, "r", "Confirme antes de enviar de novo.");
    });
    render(<MessageBubble message={msg({
      status: "failed", error_code: "storage_sign_failed", sent_by_user_id: "eu",
    })} viewerUserId="eu" onReenviar={onReenviar} />);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Confira no WhatsApp do cliente antes de enviar de novo/)).toBeInTheDocument();
    expect(onReenviar).toHaveBeenCalledWith(false);
  });

  it("mensagem da IA que falhou não tem botão", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "channel_disabled", sent_via: "ai" })}
      viewerUserId="eu" onReenviar={vi.fn(async () => undefined)} podeReenviarDeOutros />);
    expect(screen.getByTestId("motivo-da-falha")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("sem quem reenvie (leitura do super-admin) não há botão", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "channel_disabled", sent_by_user_id: "eu" })} viewerUserId="eu" />);
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });
});

/**
 * #3566 — MENÇÕES em grupo na bolha.
 *
 * O corpo que veio do WhatsApp fica cru no banco (`@75235009282237`); quem
 * resolve é a tela, pela lista `metadata.mentions`. O que se mede aqui é a
 * EXIBIÇÃO: nome do contato quando está no CRM, palavra do dicionário quando
 * não está — e cada ocorrência pelo próprio LID. O LID cru não aparece, e o
 * nome do AUTOR (`group_sender`) nunca vira rótulo de menção.
 */
describe("MessageBubble — menções de grupo (#3566)", () => {
  it("menção a contato do CRM aparece com o NOME", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "oi @75235009282237, pode vir?",
          metadata: { mentions: [{ lid: "75235009282237", phone: null, name: "Maria Exemplo" }] },
        })}
      />,
    );
    expect(screen.getByText("oi @Maria Exemplo, pode vir?")).toBeInTheDocument();
    expect(screen.queryByText(/75235009282237/)).toBeNull();
  });

  it("menção a desconhecido NÃO recebe o nome do autor (`group_sender`)", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "oi @99887766554433",
          metadata: {
            mentions: [{ lid: "99887766554433", phone: null, name: null }],
            group_sender: { name: "João do Grupo", phone: null, lid: "11111111111111" },
          },
        })}
      />,
    );
    // O `group_sender` é quem ESCREVEU; o mencionado é outra pessoa.
    expect(screen.getByText("oi @Participante")).toBeInTheDocument();
    expect(screen.queryByText(/@João do Grupo/)).toBeNull();
    expect(screen.queryByText(/99887766554433/)).toBeNull();
  });

  it("sem contato no CRM a bolha mostra a palavra do dicionário, não dígitos", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "oi @99887766554433",
          metadata: { mentions: [{ lid: "99887766554433", phone: null, name: null }] },
        })}
      />,
    );
    expect(screen.getByText("oi @Participante")).toBeInTheDocument();
    expect(screen.queryByText(/99887766554433/)).toBeNull();
  });

  it("duas menções no mesmo texto saem cada uma com o seu nome", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "@11111111111111 e @22222222222222 e @11111111111111",
          metadata: {
            mentions: [
              { lid: "11111111111111", phone: null, name: "João" },
              { lid: "22222222222222", phone: null, name: "João Pedro" },
            ],
          },
        })}
      />,
    );
    expect(screen.getByText("@João e @João Pedro e @João")).toBeInTheDocument();
  });

  it("CONTROLE: mensagem sem menção é exibida byte a byte como veio", () => {
    render(<MessageBubble message={msg({ direction: "inbound", body: "bom dia, grupo", metadata: {} })} />);
    expect(screen.getByText("bom dia, grupo")).toBeInTheDocument();
  });
});

/**
 * MENSAGEM QUE SAIU POR MODELO: o balão diz qual modelo e mostra as opções que
 * o cliente recebeu. Antes, só o corpo aparecia — quem lia a conversa não sabia
 * que tinha saído por modelo, e a resposta do cliente ("Quero mudar algo")
 * ficava solta, sem a pergunta que a originou.
 */
describe("mensagem enviada por modelo", () => {
  it("⭐ mostra o selo com o nome do modelo e os botões, na ordem", () => {
    render(
      <MessageBubble
        message={msg({
          type: "template",
          template_name: "confirmacao_de_entrega",
          body: "Olá! Seu pedido sai hoje.",
          metadata: { template_buttons: ["Sim, confirmo", "Quero mudar algo"] },
        })}
      />,
    );
    expect(screen.getByTestId("selo-do-modelo").textContent).toBe("Modelo do WhatsApp · confirmacao_de_entrega");
    const opcoes = screen.getByRole("list", { name: "Opções enviadas ao cliente" });
    expect(Array.from(opcoes.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "Sim, confirmo",
      "Quero mudar algo",
    ]);
    expect(screen.getByText("Olá! Seu pedido sai hoje.")).toBeTruthy();
  });

  it("modelo sem botões gravados (envio antigo): o selo aparece, a lista não", () => {
    render(<MessageBubble message={msg({ type: "template", template_name: "lembrete", metadata: {} })} />);
    expect(screen.getByTestId("selo-do-modelo")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Opções enviadas ao cliente" })).toBeNull();
  });

  it("texto comum não ganha selo nem opções — mesmo com botões no metadata", () => {
    render(<MessageBubble message={msg({ metadata: { template_buttons: ["X"] } })} />);
    expect(screen.queryByTestId("selo-do-modelo")).toBeNull();
    expect(screen.queryByRole("list", { name: "Opções enviadas ao cliente" })).toBeNull();
  });
});

/**
 * #5302 — A nota de voz da IA mostra o texto uma vez só.
 *
 * O envio da voz grava o texto falado no `body` e o texto original como
 * transcrição (`media_derived_text`, já `ready`). O balão mostrava os dois.
 * Com a transcrição na tela, o corpo não se repete — vale também para as
 * notas já gravadas. Sem transcrição pronta, o corpo continua sendo o texto.
 */
describe("MessageBubble — nota de voz da IA (#5302)", () => {
  const notaDeVoz = (over: Partial<Message> = {}) =>
    msg({
      type: "audio",
      sent_via: "ai",
      media_url: "/api/v1/media/m1",
      media_storage_path: "p1",
      media_mime: "audio/ogg",
      media_derived_status: "ready",
      media_derived_text: "Texto original 🎉",
      body: "texto falado já limpo",
      ...over,
    });

  it("mostra a transcrição e não repete o corpo embaixo", () => {
    render(<MessageBubble message={notaDeVoz()} />);
    expect(screen.getByTestId("transcricao-de-audio")).toHaveTextContent("Texto original 🎉");
    expect(screen.queryByText("texto falado já limpo")).toBeNull();
  });

  it("nota já gravada com os dois textos iguais: o texto aparece uma vez", () => {
    render(<MessageBubble message={notaDeVoz({ body: "Oi, tudo bem?", media_derived_text: "Oi, tudo bem?" })} />);
    expect(screen.getAllByText("Oi, tudo bem?")).toHaveLength(1);
  });

  it("controle — sem transcrição pronta, o corpo continua sendo o texto do balão", () => {
    render(<MessageBubble message={notaDeVoz({ media_derived_status: "failed", media_derived_text: null })} />);
    expect(screen.getByText("texto falado já limpo")).toBeInTheDocument();
    expect(screen.queryByTestId("transcricao-de-audio")).toBeNull();
  });
});

describe("MessageBubble — envio sem confirmação do canal", () => {
  it("diz que não há confirmação, e não que falhou", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "envio_incerto" })} />);
    expect(screen.getByText("Sem confirmação")).toBeInTheDocument();
    expect(screen.queryByText("Falhou")).not.toBeInTheDocument();
    expect(screen.getByText(/pode ter chegado ao cliente/)).toBeInTheDocument();
  });

  it("a linha parada que a varredura encerrou também não afirma a falha", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "send_timeout" })} />);
    expect(screen.getByText("Sem confirmação")).toBeInTheDocument();
    expect(screen.queryByText("Falhou")).not.toBeInTheDocument();
  });

  it("a falha provada continua dizendo que falhou", () => {
    render(<MessageBubble message={msg({ status: "failed", error_code: "envio_recusado" })} />);
    expect(screen.getByText("Falhou")).toBeInTheDocument();
    expect(screen.queryByText("Sem confirmação")).not.toBeInTheDocument();
  });
});
