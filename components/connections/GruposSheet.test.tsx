import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

import { GruposSheet } from "./GruposSheet";

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
const resposta = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : { error: data }), { status }),
  );
const respostaComMeta = (data: unknown, meta: unknown) =>
  Promise.resolve(new Response(JSON.stringify({ data, meta }), { status: 200 }));

describe("GruposSheet", () => {
  it("lista os grupos com o estado de cada um", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "2026-09-23T00:00:00Z", presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("Cliente A")).toBeInTheDocument();
    expect(screen.getByText("Família")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Cliente A/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Família/ })).not.toBeChecked();
  });

  it("ao ligar o primeiro grupo, avisa sobre o volume antes de enviar", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("switch", { name: /Família/ }));
    expect(await screen.findByText(/passa a enviar mensagens de todos os grupos/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falha do WhatsApp mantém a chave desligada e mostra o erro", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", { name: /^A/ });
    fireEvent.click(chave);
    await waitFor(() => expect(screen.getByText(/não confirmou/i)).toBeInTheDocument());
    expect(chave).not.toBeChecked();
  });

  it("grupo que o número não integra mais aparece com aviso para desligar", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "3@g.us", subject: "Grupo Antigo", enabled: true, enabledAt: "x", presente: false },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("Grupo Antigo")).toBeInTheDocument();
    expect(screen.getByText(/o número saiu deste grupo/i)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Grupo Antigo/ })).toBeChecked();
  });

  it("a lista rola dentro do próprio container, não a folha inteira", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "x", presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const item = await screen.findByText("Cliente A");
    const container = item.closest("ul")?.parentElement;
    expect(container).not.toBeNull();
    expect(container).toHaveClass("overflow-y-auto");
  });

  it("busca filtra a lista por assunto, ignorando maiúsculas e acentos", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Grupo São Paulo", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Grupo São Paulo");
    const campo = screen.getByPlaceholderText("Buscar grupo");
    fireEvent.change(campo, { target: { value: "grupo sao" } });
    expect(screen.getByText("Grupo São Paulo")).toBeInTheDocument();
    expect(screen.queryByText("Família")).not.toBeInTheDocument();
  });

  it("busca sem correspondência mostra 'Nenhum grupo encontrado'", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "não existe" },
    });
    expect(await screen.findByText("Nenhum grupo encontrado")).toBeInTheDocument();
  });

  it("lista vazia sem causa declarada mostra 'Nenhum grupo encontrado'", async () => {
    fetchMock.mockReturnValueOnce(resposta([]));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("Nenhum grupo encontrado")).toBeInTheDocument();
  });

  it("#5365: lista vazia com causa declarada diz que ignore.groups está ligado e como consertar", async () => {
    fetchMock.mockReturnValueOnce(
      respostaComMeta([], {
        causa: {
          codigo: "ignore_groups_ligado",
          mensagem:
            "A sessão deste número está com ignore.groups ligado no canal: os grupos não são lidos. Não é que o número não esteja em grupo nenhum.",
          passos: [
            'No painel do canal, abra a sessão deste número e desligue "ignorar grupos" (ignore.groups = false).',
            "Reinicie a sessão para o canal reler a configuração.",
            'Volte aqui e clique em "Atualizar lista".',
          ],
          doc: "docs/grupos-vazio-ignore-groups.md",
        },
      }),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText(/ignore\.groups ligado/)).toBeInTheDocument();
    // Não pode voltar a culpar o número quando a causa é conhecida.
    expect(screen.queryByText("Nenhum grupo encontrado")).not.toBeInTheDocument();
    // O caminho do doc aparece como texto: link relativo apontaria para a rota
    // da própria tela, e o host de quem hospeda o código não embarca (#266).
    expect(
      screen.getByText("docs/grupos-vazio-ignore-groups.md"),
    ).toBeInTheDocument();
  });

  it("mostra o contador de grupos ligados", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        { chatId: "3@g.us", subject: "C", enabled: true, enabledAt: "x", presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("2 de 3 ligados")).toBeInTheDocument();
  });

  // ── #5365 — "Liberar a leitura de grupos" na própria aba ───────────────────
  //
  // O passo a passo antigo mandava editar o filtro no painel do canal e
  // reiniciar a sessão por fora. Pelo CRM isso desfazia o conserto: a
  // (re)conexão ressincroniza o filtro a partir dos grupos ligados e volta a
  // ignorar grupos quando não há nenhum. A ação da aba abre o filtro, o CRM
  // registra a decisão e a tela recarrega a lista.
  const CAUSA_DO_ACERVO = {
    codigo: "ignore_groups_ligado",
    mensagem:
      "A sessão deste número está com ignore.groups ligado e com o acervo do histórico ativo: essa combinação pode estar escondendo os grupos.",
    passos: ['Clique em "Liberar a leitura de grupos" aqui na aba.'],
    doc: "docs/grupos-vazio-ignore-groups.md",
  };
  const LISTA_DEPOIS_DE_LIBERAR = [
    { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
  ];

  it("#5365: a causa oferece 'Liberar a leitura de grupos' e só libera depois do aviso de volume", async () => {
    let liberado = false;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        liberado = true;
        return resposta({ leitura_liberada: true, registrada_no_crm: true });
      }
      return liberado ? resposta(LISTA_DEPOIS_DE_LIBERAR) : respostaComMeta([], { causa: CAUSA_DO_ACERVO });
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Liberar a leitura de grupos" }));

    // O MESMO aviso de volume que a tela já usa ao ligar o primeiro grupo.
    expect(await screen.findByText(/passa a enviar mensagens de todos os grupos/i)).toBeInTheDocument();
    expect(liberado).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Liberar mesmo assim" }));

    // A lista volta a ser lida: o GET seguinte já traz o grupo.
    expect(await screen.findByText("Cliente A")).toBeInTheDocument();
    const puts = fetchMock.mock.calls.filter((c: unknown[]) => (c[1] as RequestInit | undefined)?.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(String((puts[0]![1] as RequestInit).body))).toEqual({ liberar_leitura: true });
  });

  it("#5365: liberação sem registro no CRM avisa que a próxima conexão pode bloquear de novo", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({ leitura_liberada: true, registrada_no_crm: false });
      return respostaComMeta([], { causa: CAUSA_DO_ACERVO });
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Liberar a leitura de grupos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Liberar mesmo assim" }));

    expect(await screen.findByText(/não consegui registrar isso no CRM/i)).toBeInTheDocument();
  });

  it("'Desligar todos' fica oculto sem nenhum grupo ligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    expect(screen.queryByRole("button", { name: "Desligar todos" })).not.toBeInTheDocument();
  });

  it("'Desligar todos' confirma e envia um PUT por grupo, sequencialmente", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "C", enabled: false, enabledAt: null, presente: true },
      ]),
    );

    const ordem: string[] = [];
    const estado: { resolver: (() => void) | null } = { resolver: null };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { group_chat_id: string };
        return new Promise((resolve) => {
          estado.resolver = () => {
            ordem.push(body.group_chat_id);
            resolve(new Response(JSON.stringify({ data: {} }), { status: 200 }));
          };
        });
      }
      return resposta([]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    fireEvent.click(screen.getByRole("button", { name: "Desligar todos" }));
    expect(
      await screen.findByText(/vão parar de aparecer no chat/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Desligar todos mesmo assim" }));

    // Só o primeiro PUT deve ter disparado até aqui — a prova de sequencial.
    await waitFor(() => expect(estado.resolver).not.toBeNull());
    const primeiraResolucao = estado.resolver;
    expect(ordem).toEqual([]);

    primeiraResolucao?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us"]));

    // O segundo PUT só é disparado DEPOIS do primeiro resolver.
    await waitFor(() => expect(estado.resolver).not.toBe(primeiraResolucao));
    fetchMock.mockReturnValueOnce(resposta([]));
    estado.resolver?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us", "2@g.us"]));
  });

  it("'Ligar todos' fica oculto quando nenhum grupo visível está desligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    expect(screen.queryByRole("button", { name: "Ligar todos" })).not.toBeInTheDocument();
  });

  it("o rótulo muda para 'Ligar os N do filtro' quando a busca está ativa", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    expect(screen.getByRole("button", { name: "Ligar todos" })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "cliente" },
    });
    expect(screen.queryByRole("button", { name: "Ligar todos" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ligar os 1 do filtro" })).toBeInTheDocument();
  });

  it("'Ligar todos' age só sobre os visíveis desligados — já ligado e filtrado fora ficam de fora", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Cliente B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({});
      return resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "Cliente B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "cliente" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Ligar os 1 do filtro" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    await waitFor(() => expect(screen.getByText("2 de 3 ligados")).toBeInTheDocument());

    const putsDeLigar = fetchMock.mock.calls.filter(
      (call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "PUT",
    );
    expect(putsDeLigar).toHaveLength(1);
    const corpo = JSON.parse(
      String((putsDeLigar[0]?.[1] as RequestInit | undefined)?.body),
    ) as { group_chat_id: string };
    expect(corpo.group_chat_id).toBe("1@g.us");
  });

  it("confirmação de 'Ligar todos' mostra a contagem e, sem nenhum ligado, também o aviso de volume", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));

    expect(await screen.findByText(/2 grupos vão ligar e aparecer no chat/i)).toBeInTheDocument();
    expect(
      screen.getByText(/grupos pessoais e de família desta lista também vão aparecer/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/passa a enviar mensagens de todos os grupos/i),
    ).toBeInTheDocument();
  });

  it("confirmação de 'Ligar todos' NÃO repete o aviso de volume quando já há grupo ligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));

    expect(await screen.findByText(/1 grupos vão ligar e aparecer no chat/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/passa a enviar mensagens de todos os grupos/i),
    ).not.toBeInTheDocument();
  });

  it("'Ligar todos' confirma e envia um PUT por grupo, sequencialmente", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
      ]),
    );

    const ordem: string[] = [];
    const estado: { resolver: (() => void) | null } = { resolver: null };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { group_chat_id: string };
        return new Promise((resolve) => {
          estado.resolver = () => {
            ordem.push(body.group_chat_id);
            resolve(new Response(JSON.stringify({ data: {} }), { status: 200 }));
          };
        });
      }
      return resposta([]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    // Só o primeiro PUT deve ter disparado até aqui — a prova de sequencial.
    await waitFor(() => expect(estado.resolver).not.toBeNull());
    const primeiraResolucao = estado.resolver;
    expect(ordem).toEqual([]);

    primeiraResolucao?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us"]));

    // O segundo PUT só é disparado DEPOIS do primeiro resolver.
    await waitFor(() => expect(estado.resolver).not.toBe(primeiraResolucao));
    fetchMock.mockReturnValueOnce(resposta([]));
    estado.resolver?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us", "2@g.us"]));
  });

  it("'Ligar todos' para no primeiro erro e reporta qual grupo falhou", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502))
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        ]),
      );

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    await waitFor(() =>
      expect(screen.getByText(/Falhou em "A" depois de ligar 0/i)).toBeInTheDocument(),
    );
  });

  it("desligar todos para no primeiro erro e reporta qual grupo falhou", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502))
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      );

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Desligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos mesmo assim" }));

    await waitFor(() =>
      expect(screen.getByText(/Falhou em "A" depois de desligar 0/i)).toBeInTheDocument(),
    );
  });

  // ── #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo" ────
  //
  // Duas chaves lado a lado sem parecer uma: a de CIMA é quem entra na inbox
  // (e mexe no filtro do WhatsApp — por isso a confirmação de volume), a de
  // BAIXO é só a IA responder. Por isso ela só existe em grupo já LIGADO: em
  // grupo fora da fila não há mensagem nenhuma para a IA responder.
  it("#2729: a chave da IA só existe em grupo LIGADO, e vem no estado do servidor", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true, iaResponde: false },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    const linhaLigado = screen.getByText("A").closest("li")!;
    const linhaDesligado = screen.getByText("B").closest("li")!;
    const chaveLigado = within(linhaLigado).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });
    expect(chaveLigado).toBeChecked();

    expect(
      within(linhaDesligado).queryByRole("switch", { name: /Permitir que a IA responda neste grupo/i }),
    ).not.toBeInTheDocument();

    // A descrição do topo já não promete a calos total da regra antiga.
    expect(screen.getByText(/A IA só responde em grupo quando você liberar/i)).toBeInTheDocument();
  });

  it("#2729: acionar a chave manda { ia_responde } na rota de grupos e não toca no filtro", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    const chave = within(screen.getByText("A").closest("li")!).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });
    expect(chave).not.toBeChecked();

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({});
      return resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: true }]);
    });

    fireEvent.click(chave);
    await waitFor(() => expect(chave).toBeChecked());

    const put = fetchMock.mock.calls.find((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "PUT");
    expect(put).toBeDefined();
    expect(String(put![0])).toContain("/groups");
    // Nem o endpoint do filtro do WhatsApp, nem o body `enabled` da outra chave.
    expect(String(put![0])).not.toContain("/intake");
    expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({
      group_chat_id: "1@g.us",
      subject: "A",
      ia_responde: true,
    });
  });

  it("#2729: recusa da rota (grupo fora da fila) mostra o erro e mantém a chave como estava", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    const chave = within(screen.getByText("A").closest("li")!).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({ code: "grupo_desligado", message: "x" }, 409);
      return resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]);
    });

    fireEvent.click(chave);
    expect(await screen.findByText(/Não foi possível salvar/i)).toBeInTheDocument();
    expect(chave).not.toBeChecked();
  });
});

/**
 * #5365 — as frases novas da ação existem em pt e em es.
 *
 * O espanhol é `completo` em `lib/i18n/registro.ts`, então chave sem `es` é
 * texto em português na tela de quem escolheu espanhol. A catraca
 * `tests/unit/i18n-espanhol-cobre-a-tela.test.ts` varre as chamadas `t()` do
 * arquivo; este teste fixa as quatro frases da AÇÃO pelo nome, para a
 * mensagem de falha dizer QUAL delas saiu.
 */
describe("GruposSheet — tradução das frases da liberação (#5365)", () => {
  it("as frases novas têm espanhol no dicionário", () => {
    const novas = [
      "Liberar a leitura de grupos",
      "Liberar mesmo assim",
      "Não foi possível liberar a leitura de grupos.",
      "A leitura foi liberada agora, mas não consegui registrar isso no CRM: a próxima conexão pode voltar a bloquear os grupos.",
    ];
    for (const chave of novas) {
      expect(DICIONARIO[chave]?.es, `falta o espanhol de ${JSON.stringify(chave)}`).toBeTruthy();
    }
  });
});

// ── #5849 — a chave por NÚMERO "Ligar grupos novos automaticamente" ─────────
describe("GruposSheet — a chave de grupos novos (#5849)", () => {
  const CHAVE = { name: "Ligar grupos novos automaticamente" } as const;

  it("vem desligada quando o servidor não manda a chave (padrão de hoje)", async () => {
    fetchMock.mockReturnValueOnce(resposta([]));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    expect(chave).not.toBeChecked();
    expect(screen.getByText(/entra já ligado no chat/i)).toBeInTheDocument();
  });

  it("vem ligada quando o servidor manda `ligar_grupos_novos: true`", async () => {
    fetchMock.mockReturnValueOnce(respostaComMeta([], { ligar_grupos_novos: true }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByRole("switch", CHAVE)).toBeChecked();
  });

  it("ligar sem nenhum grupo ligado pede o aviso de volume antes de enviar", async () => {
    fetchMock.mockReturnValueOnce(resposta([]));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("switch", CHAVE));

    expect(await screen.findByText(/passa a enviar mensagens de todos os grupos/i)).toBeInTheDocument();
    // Nada foi enviado: o aviso vem ANTES.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockReturnValueOnce(resposta({ ligar_grupos_novos: true, registrado: true }));
    fireEvent.click(screen.getByRole("button", { name: "Ligar mesmo assim" }));

    await waitFor(() => expect(screen.getByRole("switch", CHAVE)).toBeChecked());
    const put = fetchMock.mock.calls.find((c: unknown[]) => (c[1] as RequestInit | undefined)?.method === "PUT")!;
    expect(JSON.parse(String((put[1] as RequestInit).body))).toEqual({ ligar_grupos_novos: true });
  });

  it("com um grupo já ligado, ligar a chave envia direto: o número já recebe grupos", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true }]),
      )
      .mockReturnValueOnce(resposta({ ligar_grupos_novos: true, registrado: true }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("switch", CHAVE));
    expect(screen.queryByText(/passa a enviar mensagens de todos os grupos/i)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("switch", CHAVE)).toBeChecked());
  });

  it("canal sem confirmar o filtro (502) mantém a chave desligada e diz que nada mudou", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true }]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado" }, 502));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    fireEvent.click(chave);
    expect(await screen.findByText(/não confirmou a mudança/i)).toBeInTheDocument();
    expect(chave).not.toBeChecked();
  });

  it("chave que não ficou gravada no CRM avisa e não se mostra ligada", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true }]),
      )
      .mockReturnValueOnce(resposta({ ligar_grupos_novos: true, registrado: false }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    fireEvent.click(chave);
    expect(await screen.findByText(/não ficou gravada no CRM/i)).toBeInTheDocument();
    expect(chave).not.toBeChecked();
  });

  it("as frases novas da chave têm espanhol no dicionário", () => {
    const novas = [
      "Ligar grupos novos automaticamente",
      "Ligada, todo grupo novo deste número entra já ligado no chat e o que o WhatsApp já guardou da conversa é trazido junto. A IA continua calada até você ligar a chave dela em cada grupo. Desligada, todo grupo novo nasce fora do chat, como hoje.",
      "O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.",
      "A chave não ficou gravada no CRM: os grupos novos voltam a entrar desligados na próxima leitura. Tente de novo.",
    ];
    for (const chave of novas) {
      expect(DICIONARIO[chave]?.es, `falta o espanhol de ${JSON.stringify(chave)}`).toBeTruthy();
    }
  });
});

// ── #6346 (decisão B) — "Permitir controle de entrada por API" (por NÚMERO) ──
describe("GruposSheet — o interruptor de controle de entrada por API (#6346)", () => {
  const CHAVE = { name: "Permitir controle de entrada por API" } as const;

  it("vem desligado quando o servidor não manda a chave (o padrão seguro)", async () => {
    fetchMock.mockReturnValueOnce(resposta([]));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    expect(chave).not.toBeChecked();
    expect(screen.getByText(/só um gerente a liga aqui/i)).toBeInTheDocument();
  });

  it("vem ligado quando o servidor manda `controle_de_entrada_por_api: true`", async () => {
    fetchMock.mockReturnValueOnce(respostaComMeta([], { controle_de_entrada_por_api: true }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByRole("switch", CHAVE)).toBeChecked();
  });

  it("ligar envia o mesmo PUT da tela, com corpo próprio e sem grupo", async () => {
    fetchMock
      .mockReturnValueOnce(resposta([]))
      .mockReturnValueOnce(resposta({ controle_de_entrada_por_api: true, registrado: true }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    fireEvent.click(chave);
    await waitFor(() => expect(chave).toBeChecked());
    const put = fetchMock.mock.calls.find((c: unknown[]) => (c[1] as RequestInit | undefined)?.method === "PUT")!;
    expect(JSON.parse(String((put[1] as RequestInit).body))).toEqual({ controle_de_entrada_por_api: true });
  });

  it("falha de gravação no CRM avisa e não se mostra ligado", async () => {
    fetchMock
      .mockReturnValueOnce(resposta([]))
      .mockReturnValueOnce(resposta({ controle_de_entrada_por_api: true, registrado: false }));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", CHAVE);
    fireEvent.click(chave);
    expect(await screen.findByText(/o controle de entrada por API segue como estava/i)).toBeInTheDocument();
    expect(chave).not.toBeChecked();
  });

  it("as frases novas do interruptor têm espanhol no dicionário", () => {
    const novas = [
      "Permitir controle de entrada por API",
      "Ligada, as rotas de API com chave podem ler pedidos pendentes, aprovar, recusar, remover participante e ligar a aprovação de entrada deste número. A chave de API não liga esta opção: só um gerente a liga aqui. Desligada, essas rotas respondem que o controle de entrada por API está desligado.",
      "A chave não ficou gravada no CRM: o controle de entrada por API segue como estava. Tente de novo.",
    ];
    for (const chave of novas) {
      expect(DICIONARIO[chave]?.es, `falta o espanhol de ${JSON.stringify(chave)}`).toBeTruthy();
    }
  });
});
