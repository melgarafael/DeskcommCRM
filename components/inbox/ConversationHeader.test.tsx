import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationHeader } from "./ConversationHeader";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import type { EnderecoDaResposta } from "@/hooks/inbox/useEnderecoDaResposta";

/**
 * "Fechar" e "Arquivar" usavam `window.confirm()` — mesmo defeito documentado
 * em `app/app/tasks/_components/ListaDeTarefas.tsx`: bloqueado em iframe,
 * ignora o tema, não passa por `t()`. Agora usam o `AlertDialog` da casa
 * (docs/doctrine/destrutivo-pede-confirmacao.md): o botão só ABRE o diálogo,
 * a mutação só dispara no clique de DENTRO dele.
 */

const closeMutate = vi.hoisted(() => vi.fn());
const arquivarMutate = vi.hoisted(() => vi.fn());
const startCall = vi.hoisted(() => vi.fn());
const claimMutate = vi.hoisted(() => vi.fn());
const resposta = vi.hoisted(() => ({ endereco: undefined as EnderecoDaResposta | undefined }));
const iaComDonoMutate = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u1", support: null } }),
}));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: claimMutate, isPending: false }),
}));
vi.mock("@/hooks/inbox/useReleaseConversation", () => ({
  useReleaseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: closeMutate, isPending: false }),
  useReopenConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useArchiveConversation: () => ({ mutate: arquivarMutate, isPending: false }),
}));
vi.mock("@/hooks/inbox/useResumeAiAttendance", () => ({
  useResumeAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/usePauseAiAttendance", () => ({
  usePauseAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
// "IA com o dono" (#3967) usa `useMutation`: sem o mock, exigiria QueryClientProvider.
vi.mock("@/hooks/inbox/useIaComDono", () => ({
  useIaComDono: () => ({ mutate: iaComDonoMutate, isPending: false }),
}));
// Spec 21, etapa 15: o cabeçalho chama os hooks de pessoal em toda
// renderização (antes dos early returns) — sem este mock, o `useMutation` real
// exigiria QueryClientProvider e o teste inteiro caía.
vi.mock("@/hooks/contacts/usePersonalContact", () => ({
  useMarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
  useUnmarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));
vi.mock("@/components/kanban/OwnerBadge", () => ({ OwnerBadge: () => null }));
// O número da resposta (Spec 31, B2) lê react-query; este arquivo não monta
// `QueryClientProvider`. Sem resposta, o aviso "a resposta sai por" não aparece.
vi.mock("@/hooks/inbox/useEnderecoDaResposta", () => ({
  useEnderecoDaResposta: () => ({
    data: resposta.endereco ? { data: resposta.endereco } : undefined,
  }),
}));
// A faixa da carteira (#2591) lê a carteira com react-query; este arquivo mede
// a barra de ações, não a carteira (que tem arquivo próprio).
vi.mock("@/components/inbox/FaixaDaCarteira", () => ({ FaixaDaCarteira: () => null }));
vi.mock("@/components/inbox/ReassignDialog", () => ({ ReassignDialog: () => null }));
vi.mock("@/components/inbox/SnoozeButton", () => ({ SnoozeButton: () => null }));
vi.mock("@/components/inbox/JanelaSelo", () => ({ JanelaSelo: () => null }));
// O atendimento conjunto (#2542) tem arquivo de teste próprio; este arquivo mede
// a barra de ações, e o componente novo lê react-query (exigiria provider).
vi.mock("@/components/inbox/ParticipantesDaConversa", () => ({
  ParticipantesDaConversa: () => null,
  // O diálogo do convite deixou de morar dentro do menu ⋯ (#3003) e passou a
  // ser montado pelo cabeçalho: os dois nomes precisam existir no dublê.
  DialogoDeConvite: () => null,
}));
vi.mock("@/components/inbox/ChannelLogo", () => ({ ChannelLogo: () => null }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: { configured: true, paired: true } }),
}));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall }),
}));

function conversa(status: string): ConversationWithContact {
  return {
    id: "conv-1",
    organization_id: "org-1",
    contact_id: "contato-1",
    channel_session_id: "sess-1",
    channel: "whatsapp",
    status,
    status_changed_at: new Date().toISOString(),
    service_revision: 3,
    assigned_to_user_id: null,
    assigned_to_user_name: null,
    assignee_kind: null,
    assigned_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    last_message_at: null,
    last_message_preview: null,
    unread_count_for_assignee: 0,
    is_group: false,
    group_chat_id: null,
    tags: [],
    metadata: {},
    snooze_until: null,
    contacts: null,
    channel_sessions: null,
  } as unknown as ConversationWithContact;
}

/**
 * Abre o menu ⋯ (#3003): "Chamar", "Arquivar" e "Marcar como pessoal" deixaram a
 * barra e moram nele. Radix abre no `pointerdown`, então o clique do userEvent
 * seria um caminho diferente do real — o `fireEvent` é o mesmo gesto da tela.
 */
async function abrirOMenu(): Promise<HTMLElement> {
  fireEvent.pointerDown(screen.getByTestId("menu-de-acoes"), {
    button: 0,
    ctrlKey: false,
    pointerId: 1,
  });
  return await screen.findByTestId("menu-de-acoes-conteudo");
}

beforeEach(() => {
  closeMutate.mockReset();
  arquivarMutate.mockReset();
  startCall.mockReset();
  claimMutate.mockReset();
  resposta.endereco = undefined;
  iaComDonoMutate.mockReset();
});

describe("ConversationHeader — 'IA com o dono' (#3967)", () => {
  // Abre o ⋯ antes de perguntar: com o menu fechado o `queryByTestId` devolveria
  // null em QUALQUER estado, e os casos de ausência passariam sem medir nada.
  it("conversa SEM dono não mostra o interruptor (não há dono a preservar)", async () => {
    render(<ConversationHeader conversation={conversa("open")} />);
    await abrirOMenu();
    expect(screen.queryByTestId("ia-com-o-dono")).toBeNull();
  });

  it("conversa com dono: desligado, liga com um clique", async () => {
    const atual = conversa("claimed");
    atual.assigned_to_user_id = "u1";
    render(<ConversationHeader conversation={atual} />);
    await abrirOMenu();

    const item = screen.getByTestId("ia-com-o-dono");
    expect(item).toHaveAttribute("role", "menuitemcheckbox");
    expect(item).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByTestId("badge-ia-com-o-dono")).toBeNull();
    fireEvent.click(item);
    expect(iaComDonoMutate).toHaveBeenCalledWith({ conversation_id: "conv-1", ligado: true });
  });

  it("modo ligado: marcado no menu, com selo à vista, e o clique desliga", async () => {
    const atual = conversa("claimed");
    atual.assigned_to_user_id = "u1";
    (atual as { metadata: unknown }).metadata = { ai_com_dono: true };
    render(<ConversationHeader conversation={atual} />);
    // O selo ANTES de abrir: é ele que diz o estado com o menu fechado.
    expect(screen.getByTestId("badge-ia-com-o-dono")).toHaveTextContent("IA com o dono");
    await abrirOMenu();

    const item = screen.getByTestId("ia-com-o-dono");
    expect(item).toHaveAttribute("aria-checked", "true");
    fireEvent.click(item);
    expect(iaComDonoMutate).toHaveBeenCalledWith({ conversation_id: "conv-1", ligado: false });
  });

  it("modo ligado com o automático calado: quem fala é o selo do motivo, não o do modo", () => {
    const atual = conversa("claimed");
    atual.assigned_to_user_id = "u1";
    (atual as { metadata: unknown }).metadata = { ai_com_dono: true };
    atual.bot_silenced_until = "infinity";
    render(<ConversationHeader conversation={atual} />);
    expect(screen.getByTestId("badge-atendimento-humano")).toBeInTheDocument();
    expect(screen.queryByTestId("badge-ia-com-o-dono")).toBeNull();
  });

  it("conversa encerrada não mostra o interruptor nem o selo", async () => {
    const atual = conversa("closed");
    atual.assigned_to_user_id = "u1";
    (atual as { metadata: unknown }).metadata = { ai_com_dono: true };
    render(<ConversationHeader conversation={atual} />);
    expect(screen.queryByTestId("badge-ia-com-o-dono")).toBeNull();
    await abrirOMenu();
    expect(screen.queryByTestId("ia-com-o-dono")).toBeNull();
  });
});

/**
 * O BOTÃO "ASSUMIR" NUNCA SOME (#3012).
 *
 * Ele é a SAÍDA da regra que trava a caixa de mensagem até alguém assumir: se
 * ele desaparecesse em algum estado, a conversa ficaria sem caminho de volta. O
 * cabeçalho não conhece a preferência da organização de propósito — quem lê a
 * opção é o compositor —, então estes casos medem o que não pode depender dela:
 * o botão existe e funciona com a conversa SEM dono, e continua existindo com a
 * conversa já assumida por outra pessoa (onde ele é o gesto de reatribuir).
 */
describe("ConversationHeader — 'Assumir' é a saída da trava (#3012)", () => {
  it("aparece e assume numa conversa SEM dono", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={conversa("open")} />);

    const botao = screen.getByRole("button", { name: "Assumir" });
    await user.click(botao);

    expect(claimMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_assignee: null,
    });
  });

  it("continua visível com a conversa já assumida por OUTRO atendente", () => {
    const atual = conversa("open");
    atual.assigned_to_user_id = "u2";
    render(<ConversationHeader conversation={atual} />);

    expect(screen.getByRole("button", { name: "Assumir" })).toBeInTheDocument();
  });
});

describe("ConversationHeader — chamada de voz na Inbox", () => {
  it("mostra Chamar e liga para o contato da conversa", async () => {
    const user = userEvent.setup();
    const atual = conversa("open");
    atual.contacts = {
      id: "contato-1",
      display_name: "Raphael",
      name: "Raphael",
      phone_number: "+5511999999999",
      tags: [],
      is_blocked: false,
      is_personal: false,
      is_anonymized: false,
    };
    render(<ConversationHeader conversation={atual} />);

    await abrirOMenu();
    await user.click(screen.getByTestId("acao-chamar"));
    expect(startCall).toHaveBeenCalledWith("contato-1");
  });

  it("não oferece chamada individual para um grupo", async () => {
    const atual = conversa("open");
    atual.is_group = true;
    atual.contacts = {
      id: "contato-1",
      display_name: "Grupo",
      name: "Grupo",
      phone_number: "+5511999999999",
      tags: [],
      is_blocked: false,
      is_personal: false,
      is_anonymized: false,
    };
    render(<ConversationHeader conversation={atual} />);
    // No menu, e não na barra: o guarda de grupo continua sendo do `DialButton`.
    const menu = await abrirOMenu();
    expect(within(menu).queryByTestId("acao-chamar")).toBeNull();
  });
});

describe("ConversationHeader — Fechar e Arquivar por AlertDialog", () => {
  it("Fechar pede confirmação e só encerra no clique de dentro do diálogo", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={conversa("open")} />);

    await user.click(screen.getByRole("button", { name: "Fechar" }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText("Fechar esta conversa?")).toBeTruthy();
    expect(closeMutate).not.toHaveBeenCalled();

    await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(closeMutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo2 = await screen.findByRole("alertdialog");
    await user.click(within(dialogo2).getByRole("button", { name: "Fechar" }));

    await waitFor(() => expect(closeMutate).toHaveBeenCalledTimes(1));
    expect(closeMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_revision: 3,
    });
  });

  it("Arquivar, numa conversa aberta, avisa que o atendimento é encerrado junto", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={conversa("open")} />);

    await abrirOMenu();
    await user.click(screen.getByTestId("acao-arquivar"));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText("Arquivar esta conversa?")).toBeTruthy();
    expect(
      within(dialogo).getByText(
        "Arquivar encerra este atendimento e guarda a conversa no histórico. Se o cliente escrever de novo, ela volta.",
      ),
    ).toBeTruthy();
    expect(arquivarMutate).not.toHaveBeenCalled();

    await user.click(within(dialogo).getByRole("button", { name: "Arquivar" }));
    await waitFor(() => expect(arquivarMutate).toHaveBeenCalledTimes(1));
    expect(arquivarMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_revision: 3,
    });
  });

  it("Arquivar, numa conversa já encerrada, não repete o aviso de encerramento", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={conversa("closed")} />);

    await abrirOMenu();
    await user.click(screen.getByTestId("acao-arquivar"));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText("Arquivar esta conversa?")).toBeTruthy();
    expect(
      screen.queryByText(
        "Arquivar encerra este atendimento e guarda a conversa no histórico. Se o cliente escrever de novo, ela volta.",
      ),
    ).toBeNull();
  });
});

describe("ConversationHeader — busca dentro da conversa (#1793)", () => {
  it("o botão só existe com quem o atenda, e só abre a busca — nenhuma ação de atendimento", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ConversationHeader conversation={conversa("open")} />);
    expect(screen.queryByRole("button", { name: "Buscar nesta conversa" })).toBeNull();

    const buscar = vi.fn();
    rerender(
      <ConversationHeader conversation={conversa("open")} onBuscar={buscar} buscaAberta={false} />,
    );
    const botao = screen.getByRole("button", { name: "Buscar nesta conversa" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    await user.click(botao);
    expect(buscar).toHaveBeenCalledOnce();
    expect(closeMutate).not.toHaveBeenCalled();
    expect(arquivarMutate).not.toHaveBeenCalled();
  });
});

/**
 * FECHAR UMA CONVERSA DE CONTATO COM A EQUIPE — A PERGUNTA QUE FALTAVA (#3313).
 *
 * A trava de humano mora no CONTATO (`contacts.force_human`), não na conversa:
 * fechar não a soltava, e a próxima mensagem daquele cliente, dias depois, era
 * pulada pela IA sem ninguém perceber. O diálogo de fechamento passa a
 * perguntar, com «Devolver ao automático ao fechar» MARCADO por padrão.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 *   - pôr a pergunta em toda conversa: o caso "sem a trava" acusa (a escolha
 *     apareceria onde não há trava nenhuma para soltar);
 *   - inverter o padrão (nascer marcado em "manter"): o primeiro caso acusa;
 *   - mandar a chave sempre: o caso "sem a trava" acusa, porque o corpo
 *     ganharia um `devolver_ao_automatico: false` que ninguém pediu.
 */
describe("ConversationHeader — fechar conversa de contato com a equipe (#3313)", () => {
  function comTrava(force_human: boolean, status = "open"): ConversationWithContact {
    const atual = conversa(status);
    atual.contacts = {
      id: "contato-1",
      display_name: "Raphael",
      name: "Raphael",
      phone_number: "+5511999999999",
      tags: [],
      is_blocked: false,
      is_personal: false,
      is_anonymized: false,
      force_human,
    } as unknown as ConversationWithContact["contacts"];
    return atual;
  }

  it("contato travado: o diálogo pergunta e «Devolver ao automático» vem MARCADO", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={comTrava(true)} />);

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo = await screen.findByRole("alertdialog");

    expect(within(dialogo).getByTestId("escolha-ao-fechar")).toBeTruthy();
    expect(within(dialogo).getByTestId("fechar-devolver-ao-automatico")).toBeChecked();
    expect(within(dialogo).getByTestId("fechar-manter-com-a-equipe")).not.toBeChecked();

    await user.click(within(dialogo).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(closeMutate).toHaveBeenCalledTimes(1));
    expect(closeMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_revision: 3,
      devolver_ao_automatico: true,
    });
  });

  it("«Manter com a equipe»: fecha e manda NÃO devolver — a trava continua", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={comTrava(true)} />);

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo = await screen.findByRole("alertdialog");

    await user.click(within(dialogo).getByTestId("fechar-manter-com-a-equipe"));
    expect(within(dialogo).getByTestId("fechar-manter-com-a-equipe")).toBeChecked();
    expect(within(dialogo).getByTestId("fechar-devolver-ao-automatico")).not.toBeChecked();

    await user.click(within(dialogo).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(closeMutate).toHaveBeenCalledTimes(1));
    expect(closeMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_revision: 3,
      devolver_ao_automatico: false,
    });
  });

  it("cancelar e reabrir volta ao PADRÃO MARCADO — a escolha não fica grudada", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={comTrava(true)} />);

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo = await screen.findByRole("alertdialog");
    await user.click(within(dialogo).getByTestId("fechar-manter-com-a-equipe"));
    await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo2 = await screen.findByRole("alertdialog");
    expect(within(dialogo2).getByTestId("fechar-devolver-ao-automatico")).toBeChecked();
    expect(closeMutate).not.toHaveBeenCalled();
  });

  it("sem a trava: não pergunta nada e o fechamento é o de sempre", async () => {
    const user = userEvent.setup();
    render(<ConversationHeader conversation={comTrava(false)} />);

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    const dialogo = await screen.findByRole("alertdialog");

    expect(within(dialogo).queryByTestId("escolha-ao-fechar")).toBeNull();

    await user.click(within(dialogo).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(closeMutate).toHaveBeenCalledTimes(1));
    expect(closeMutate).toHaveBeenCalledWith({
      conversation_id: "conv-1",
      expected_revision: 3,
    });
  });
});

/**
 * A linha só existe com as três condições juntas: a ficha tem telefone extra, o
 * canal responde pela última mensagem recebida e a rota devolveu um número.
 * Fora disso a resposta sai pelo principal, que o cabeçalho já mostra.
 */
describe("ConversationHeader — por qual número a resposta sai (Spec 31, B2)", () => {
  function comTelefone(): ConversationWithContact {
    const atual = conversa("open");
    atual.contacts = {
      id: "contato-1",
      display_name: "Raphael",
      name: "Raphael",
      phone_number: "+5511999990001",
      tags: [],
    } as unknown as ConversationWithContact["contacts"];
    return atual;
  }
  const doExtra: EnderecoDaResposta = {
    phone_number: "+5511999990002",
    via: "ultima_recebida",
    has_extras: true,
    follows_last_inbound: true,
  };

  it("com extra, no canal que segue a última recebida: mostra o número do extra", () => {
    resposta.endereco = doExtra;
    render(<ConversationHeader conversation={comTelefone()} />);

    expect(screen.getByTestId("resposta-sai-por")).toHaveTextContent(
      "A resposta sai por: +5511999990002",
    );
  });

  it("a linha tem o número inteiro no title, para o truncate de 768 px não escondê-lo (#4242, item 3)", () => {
    resposta.endereco = doExtra;
    render(<ConversationHeader conversation={comTelefone()} />);

    const linha = screen.getByTestId("resposta-sai-por");
    const titulo = linha.getAttribute("title") ?? "";
    // Sabotagem: tirar o `title` faz este caso cair — sobra só o texto cortado.
    expect(titulo).toBe(linha.textContent);
    expect(titulo.replace(/\D/g, "")).toContain((doExtra.phone_number ?? "").replace(/\D/g, ""));
  });

  it.each<[string, Partial<EnderecoDaResposta>]>([
    ["a ficha não tem extra", { has_extras: false }],
    ["o canal responde pelo principal", { follows_last_inbound: false }],
    ["a rota não devolveu número", { phone_number: null }],
  ])("sem linha quando %s", (_, diferenca) => {
    resposta.endereco = { ...doExtra, ...diferenca };
    render(<ConversationHeader conversation={comTelefone()} />);

    expect(screen.queryByTestId("resposta-sai-por")).toBeNull();
  });
});


describe("celular deitado (max-height: 600px e pointer: coarse) — o que sai da barra entra no menu", () => {
  /**
   * `matchMedia` do jsdom não existe: o dublê avalia cada condição da
   * pergunta (`(a) and (b)`) contra uma tela de altura `curta` e ponteiro
   * `ponteiro`. Condição que ele não conhece responde "não".
   */
  function comAlturaCurta(curta: boolean, ponteiro: "coarse" | "fine" = "coarse") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.split(" and ").every((c) =>
          c.trim() === "(max-height: 600px)" ? curta : c.trim() === `(pointer: ${ponteiro})`,
        ),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }

  afterEach(() => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  });

  it("em tela alta, Transferir, Fechar e a lupa seguem na barra", () => {
    comAlturaCurta(false);
    render(<ConversationHeader conversation={conversa("open")} onBuscar={() => {}} />);
    expect(screen.getByTestId("acao-transferir")).toBeTruthy();
    expect(screen.getByTestId("acao-fechar")).toBeTruthy();
    expect(screen.getByTestId("buscar-na-conversa")).toBeTruthy();
  });

  it("em tela curta, eles saem da barra e entram no ⋯ com o mesmo nome", async () => {
    comAlturaCurta(true);
    render(<ConversationHeader conversation={conversa("open")} onBuscar={() => {}} />);
    // A barra guarda só o essencial: nada de Transferir, Fechar ou lupa.
    expect(screen.queryByTestId("acao-transferir")).toBeNull();
    expect(screen.queryByTestId("acao-fechar")).toBeNull();
    expect(screen.queryByTestId("buscar-na-conversa")).toBeNull();
    // E nada some da conversa: os três estão no menu com o mesmo texto.
    const menu = await abrirOMenu();
    expect(within(menu).getByTestId("acao-transferir-menu")).toBeTruthy();
    expect(within(menu).getByTestId("acao-fechar-menu")).toBeTruthy();
    expect(within(menu).getByTestId("buscar-na-conversa-menu")).toBeTruthy();
  });

  it("no computador com janela baixa (ponteiro fino), a barra fica inteira", () => {
    // Notebook com escala de 150 %: ~600 px úteis, mas mouse. Não é celular deitado.
    comAlturaCurta(true, "fine");
    render(<ConversationHeader conversation={conversa("open")} onBuscar={() => {}} />);
    expect(screen.getByTestId("acao-transferir")).toBeTruthy();
    expect(screen.getByTestId("acao-fechar")).toBeTruthy();
    expect(screen.getByTestId("buscar-na-conversa")).toBeTruthy();
  });
});
