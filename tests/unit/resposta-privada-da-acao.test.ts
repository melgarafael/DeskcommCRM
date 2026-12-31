/**
 * A AÇÃO `reply_private_comment` (#5932) — o que sai quando o comentário casa.
 *
 * O caminho HTTP é MOCKADO: este arquivo mede a DECISÃO da ação (quem pode
 * receber, quando não mandar, o que o recibo guarda), não a API do provedor. O
 * teste de ponta (`tests/unit/resposta-privada-do-comentario.test.ts`) cobre
 * webhook assinado → ingestão → evento → motor → ação com o mesmo `fetch`
 * dublado.
 *
 * O dublê de banco aplica os filtros de verdade: tirar o `organization_id` de
 * uma consulta faz o teste ver a linha de outra empresa, que é o defeito que
 * ele existe para pegar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { credsMock } = vi.hoisted(() => ({ credsMock: vi.fn() }));

vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  zernioCredsForAccountId: credsMock,
}));

import { getAction } from "@/lib/automation/actions";
import { statusDoRun } from "@/lib/automation/engine";
import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { resultadoParaRecibo } from "@/lib/automation/resultado-para-recibo";
import type { ActionCtx } from "@/lib/automation/types";
import "@/lib/automation/actions/reply-private-comment";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const OUTRA_SESSION = "44444444-4444-4444-8444-444444444444";
const CONTACT = "55555555-5555-4555-8555-555555555555";
const OUTRO_CONTACT = "66666666-6666-4666-8666-666666666666";
const RULE = "77777777-7777-4777-8777-777777777777";
const CONTA = "conta-instagram-a";
const CONTA_B = "conta-instagram-b";
const POST = "17890000000000001";
const COMENTARIO = "comentario-1";

type Linha = Record<string, unknown>;
type Erro = { message: string } | null;

const estado: {
  comments: Linha[];
  sessions: Linha[];
  contacts: Linha[];
  organizations: Linha[];
  rules: Linha[];
  erroComments: Erro;
  erroSessions: Erro;
  erroContacts: Erro;
  erroOrgs: Erro;
  erroRules: Erro;
  erroSessaoNaSegunda: boolean;
  leiturasSessao: number;
  aoLerComments?: () => void;
} = {
  comments: [],
  sessions: [],
  contacts: [],
  organizations: [],
  rules: [],
  erroComments: null,
  erroSessions: null,
  erroContacts: null,
  erroOrgs: null,
  erroRules: null,
  erroSessaoNaSegunda: false,
  leiturasSessao: 0,
  aoLerComments: undefined,
};

const agora = () => new Date().toISOString();
const haDias = (dias: number) => new Date(Date.now() - dias * 24 * 60 * 60 * 1000).toISOString();

function consulta(linhas: Linha[], erro: Erro, erroNaLeitura?: () => Erro, projecaoInicial?: string) {
  const filtros: Array<[string, unknown]> = [];
  let projecao: string | null = projecaoInicial ?? null;
  const q = {
    select: (campos?: string) => {
      projecao = campos ?? null;
      return q;
    },
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    // Sem inscrições nem horários neste dublê. O motor com esses dados
    // é exercitado no teste que parte do comentário.
    in: () => q,
    gte: () => q,
    order: () => q,
    limit: () => q,
    is: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    maybeSingle: async () => {
      const erroDaLeitura = erroNaLeitura?.() ?? erro;
      if (erroDaLeitura) return { data: null, error: erroDaLeitura };
      const linha = linhas.find((l) => filtros.every(([c, v]) => (l[c] ?? null) === v)) ?? null;
      if (!linha || !projecao || projecao.includes("*")) return { data: linha, error: null };
      const campos = projecao.split(",").map((c) => c.trim()).filter(Boolean);
      return {
        data: Object.fromEntries(campos.map((campo) => [campo, linha[campo]])),
        error: null,
      };
    },
  };
  return q;
}

const admin = {
  from: (nome: string) => ({
    select: (campos?: string) =>
      nome === "channel_comments"
        ? consulta(estado.comments, estado.erroComments, () => {
            const uma = estado.aoLerComments;
            estado.aoLerComments = undefined;
            uma?.();
            return null;
          }, campos)
        : nome === "channel_sessions"
          ? consulta(estado.sessions, estado.erroSessions, () => {
              if (!estado.erroSessaoNaSegunda) return null;
              estado.leiturasSessao += 1;
              return estado.leiturasSessao >= 2 ? { message: "db down na releitura" } : null;
            }, campos)
          : nome === "contacts"
            ? consulta(estado.contacts, estado.erroContacts, undefined, campos)
            : nome === "organizations"
              ? consulta(estado.organizations, estado.erroOrgs, undefined, campos)
              : nome === "automation_rules"
                ? consulta(estado.rules, estado.erroRules, undefined, campos)
                : consulta([], null, undefined, campos),
  }),
} as unknown as ActionCtx["admin"];

function evento(over: Linha = {}) {
  return {
    id: "evt-1",
    organization_id: ORG,
    event_type: "instagram.comment",
    entity_kind: "contact",
    entity_id: CONTACT,
    payload: {
      text: "QUERO o link",
      comment_id: COMENTARIO,
      post_id: POST,
      channel_session_id: SESSION,
      contact_id: CONTACT,
    },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    ...over,
  } as ActionCtx["event"];
}

function ctx(over: Partial<ActionCtx> = {}): ActionCtx {
  return {
    admin,
    organizationId: ORG,
    ruleId: RULE,
    ruleName: "Responde quem comentou",
    event: evento(),
    context: {
      contact: {
        id: CONTACT,
        name: "Ana Souza",
        phone_number: null,
        is_blocked: false,
        consent: { marketing: { declined_at: null } },
      },
    },
    requestId: "req-1",
    actionIndex: 0,
    ...over,
  } as ActionCtx;
}

function linhaDoComentario(over: Linha = {}): Linha {
  return {
    id: "linha-1",
    organization_id: ORG,
    channel_session_id: SESSION,
    provider: "zernio_social",
    platform: "instagram",
    post_id: POST,
    external_id: COMENTARIO,
    contact_id: CONTACT,
    author_id: "autor_1",
    comment_created_at: haDias(1),
    ...over,
  };
}

function sessao(over: Linha = {}): Linha {
  return {
    id: SESSION,
    organization_id: ORG,
    provider: "zernio_social",
    status: "WORKING",
    archived_at: null,
    metadata: { social_platform: "instagram" },
    zernio_account_id: CONTA,
    ...over,
  };
}

const CONFIG = { template: "Oi {{primeiro_nome}}, mandei o link no seu direct." };

function usarTemplate(template: string) {
  estado.rules[0]!.actions = [{ type: "reply_private_comment", config: { template } }];
}

let fetchMock: ReturnType<typeof vi.fn>;

function resposta(corpo: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(corpo === null ? null : JSON.stringify(corpo), { status, headers });
}

async function executar(config: unknown = CONFIG, c: ActionCtx = ctx()) {
  const acao = getAction("reply_private_comment");
  if (!acao) throw new Error("a ação reply_private_comment não está registrada");
  return acao.execute(c, config as Record<string, unknown>);
}

beforeEach(() => {
  estado.comments = [linhaDoComentario()];
  estado.sessions = [sessao()];
  estado.erroComments = null;
  estado.erroSessions = null;
  estado.erroContacts = null;
  estado.erroOrgs = null;
  estado.contacts = [
    {
      id: CONTACT,
      organization_id: ORG,
      is_blocked: false,
      name: "Ana Souza",
      is_anonymized: false,
      is_personal: false,
      phone_number: null,
      social_identity: null,
      consent: {},
    },
  ];
  estado.organizations = [{ id: ORG, status: "active" }];
  estado.rules = [
    {
      id: RULE,
      organization_id: ORG,
      is_active: true,
      trigger_event: "instagram.comment",
      trigger_config: { posts: [POST], palavras: ["QUERO"] },
      conditions: [],
      actions: [{ type: "reply_private_comment", config: CONFIG }],
    },
  ];
  estado.erroRules = null;
  estado.aoLerComments = undefined;
  estado.erroSessaoNaSegunda = false;
  estado.leiturasSessao = 0;
  process.env.ZERNIO_API_BASE_URL = "https://zernio.test/api";
  credsMock.mockReset();
  credsMock.mockResolvedValue({
    accountId: CONTA,
    apiKey: "chave-de-teste",
    baseUrl: "https://zernio.test/api",
    source: "session",
  });
  fetchMock = vi.fn(async () =>
    resposta({ status: "success", messageId: "msg-1", commentId: COMENTARIO, platform: "instagram" }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ZERNIO_API_BASE_URL;
});

describe("o caminho normal", () => {
  it("⭐ comentário normal, contato SEM telefone: uma chamada, URL e corpo certos", async () => {
    const resultado = await executar();

    expect(resultado.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://zernio.test/api/v1/inbox/comments/${POST}/${COMENTARIO}/private-reply`,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      accountId: CONTA,
      message: "Oi Ana, mandei o link no seu direct.",
    });
    expect(resultado.detail).toMatchObject({ message_id: "msg-1" });
  });

  it("a conta sai da SESSÃO do comentário, não de outra sessão da mesma empresa", async () => {
    estado.sessions = [
      sessao({ id: OUTRA_SESSION, zernio_account_id: CONTA_B }),
      sessao({ id: SESSION, zernio_account_id: CONTA }),
    ];

    const resultado = await executar();

    expect(resultado.status).toBe("success");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).accountId).toBe(CONTA);
  });

  it("texto que renderiza vazio NÃO vira DM em branco", async () => {
    usarTemplate("{{lead.title}}");
    const resultado = await executar({ template: "{{lead.title}}" }, ctx());
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "texto_da_resposta_vazio" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("config sem texto é recusa de configuração, não sucesso", async () => {
    usarTemplate("   ");
    const resultado = await executar({ template: "   " });
    expect(resultado).toMatchObject({ status: "failed", error: "missing_config" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("reentrega e a única resposta por comentário", () => {
  it("a segunda tentativa no mesmo comentário é recusada pelo provedor como oportunidade gasta", async () => {
    // A primeira passa; o provedor recusa a segunda com `privateReplyConsumed`.
    fetchMock
      .mockResolvedValueOnce(resposta({ status: "success", messageId: "msg-1" }))
      .mockResolvedValueOnce(resposta({ details: { privateReplyConsumed: true } }, 400));

    const primeira = await executar();
    const segunda = await executar();

    expect(primeira.status).toBe("success");
    expect(segunda).toMatchObject({
      status: "skipped",
      detail: { reason: "oportunidade_de_resposta_esgotada", upstream_status: 400 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("a linha e o evento precisam contar a mesma história", () => {
  it("organização diferente: nem acha a linha, zero chamadas", async () => {
    estado.comments = [linhaDoComentario({ organization_id: OUTRA_ORG })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "comentario_nao_encontrado" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sessão diferente: não manda pela conta do evento", async () => {
    estado.comments = [linhaDoComentario({ channel_session_id: OUTRA_SESSION })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "comentario_divergente" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("post diferente: não responde o comentário de outro post", async () => {
    estado.comments = [linhaDoComentario({ post_id: "17990000000000002" })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "comentario_divergente" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("contato diferente: não usa a guarda de outra ficha", async () => {
    estado.comments = [linhaDoComentario({ contact_id: OUTRO_CONTACT })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "comentario_divergente" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("evento de outro gatilho não executa a ação", async () => {
    const resultado = await executar(CONFIG, ctx({ event: evento({ event_type: "lead.created" }) }));
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "evento_sem_comentario" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("payload sem comment_id não executa a ação", async () => {
    const resultado = await executar(
      CONFIG,
      ctx({ event: evento({ payload: { post_id: POST, channel_session_id: SESSION, contact_id: CONTACT } }) }),
    );
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "evento_sem_comentario" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leitura da linha falhando é falha de infraestrutura, zero chamadas", async () => {
    estado.erroComments = { message: "db down" };
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "internal_error" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("quem não pode receber", () => {
  it("contato bloqueado: zero chamadas", async () => {
    estado.contacts[0]!.is_blocked = true;
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "contact_blocked" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("contato que recusou mensagens: zero chamadas", async () => {
    estado.contacts[0]!.consent = { marketing: { declined_at: agora() } };
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "consent_declined" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("contato ausente da organização: zero chamadas", async () => {
    estado.contacts = [];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "no_contact" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("comentário sem contato na linha: zero chamadas", async () => {
    estado.comments = [linhaDoComentario({ contact_id: null })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "comentario_divergente" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("o canal", () => {
  it("desativado pelo operador: zero chamadas", async () => {
    estado.sessions = [sessao({ metadata: { social_platform: "instagram", disabled: true } })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "canal_desativado" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("arquivado: zero chamadas", async () => {
    estado.sessions = [sessao({ archived_at: agora() })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "conta_arquivada" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("não está WORKING: zero chamadas", async () => {
    estado.sessions = [sessao({ status: "STOPPED" })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "canal_inativo" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sessão de outra organização não é encontrada: zero chamadas", async () => {
    estado.sessions = [sessao({ organization_id: OUTRA_ORG })];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "canal_nao_encontrado" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("credencial ausente: falha com motivo próprio, zero chamadas", async () => {
    credsMock.mockResolvedValueOnce(null);
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "conta_social_sem_chave" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leitura da sessão falhando: falha de infraestrutura, zero chamadas", async () => {
    estado.erroSessions = { message: "db down" };
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "canal_indisponivel" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leitura da credencial falhando: falha de infraestrutura, zero chamadas", async () => {
    credsMock.mockImplementationOnce(() => {
      throw new Error("db down");
    });
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "canal_indisponivel" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a janela de 7 dias e as recusas do provedor", () => {
  it("mais de 7 dias na linha: zero chamadas, motivo próprio", async () => {
    estado.comments = [linhaDoComentario({ comment_created_at: haDias(8) })];
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "janela_de_7_dias_expirada" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("subcódigo 2534023 (já respondido): recusa esperada, sem segundo envio", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta(
        {
          error: { code: 100, message: "já respondido" },
          platformError: { code: 100, error_subcode: 2534023, message: "already replied" },
        },
        400,
      ),
    );
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "comentario_ja_respondido", upstream_status: 400 },
    });
    // O texto cru do provedor não entra no recibo.
    expect(JSON.stringify(resultado)).not.toContain("already replied");
  });

  it("subcódigo 2534024 (mais de 7 dias): recusa esperada", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta(
        { platformError: { code: 100, error_subcode: 2534024, message: "too old" } },
        400,
      ),
    );
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "janela_de_7_dias_expirada" },
    });
  });

  it("429 com not_sent: não saiu, motivo de limite e cabeçalho de espera", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta({ details: { privateReplyOutcome: "not_sent" } }, 429, { "retry-after": "60" }),
    );
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "limite_do_provedor", upstream_status: 429 },
    });
  });

  it("502 com unknown: resultado incerto, falha — nunca sucesso por omissão", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta({ details: { privateReplyOutcome: "unknown" } }, 502),
    );
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "failed",
      error: "resultado_incerto",
      detail: { reason: "resultado_incerto", upstream_status: 502 },
    });
  });

  it("falha de rede/timeout depois do pedido: resultado incerto", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "resultado_incerto" });
  });

  it("400 sem subcódigo conhecido: falha do provedor", async () => {
    fetchMock.mockResolvedValueOnce(resposta({ error: { message: "sem motivo" } }, 400));
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", error: "falha_do_provedor" });
  });
});

describe("modo de teste do canal antes de falar com o cliente", () => {
  const emTeste = () => ({
    ...metadataInicialDoCanal(),
    social_platform: "instagram",
  });

  it("canal em teste e contato FORA da lista: zero chamadas", async () => {
    estado.sessions = [sessao({ metadata: emTeste() })];
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "fora_da_lista_de_teste" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("canal em teste e identidade social NA lista: envia, mesmo sem telefone", async () => {
    const identidade = "instagram:0123456789abcdef01234567:autor_1";
    estado.sessions = [
      sessao({ metadata: { ...emTeste(), ai_test_social_identities: [identidade] } }),
    ];
    estado.contacts[0]!.social_identity = identidade;
    const resultado = await executar();
    expect(resultado.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("canal formalmente aberto: envia sem lista", async () => {
    estado.sessions = [
      sessao({ metadata: { ...emTeste(), ai_gate_mode: "open" } }),
    ];
    const resultado = await executar();
    expect(resultado.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leitura do modo de teste falha depois da sessão: NÃO envia e falha com motivo próprio", async () => {
    estado.erroSessaoNaSegunda = true;
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "failed",
      error: "canal_indisponivel",
      detail: { reason: "canal_indisponivel" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("anonimização depois de o comentário entrar na fila", () => {
  it("contato anonimizado antes do envio: zero chamadas", async () => {
    estado.contacts[0]!.is_anonymized = true;
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "contato_anonimizado" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("autor do comentário apagado (author_id removido): zero chamadas", async () => {
    estado.comments = [linhaDoComentario({ author_id: "removido" })];
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "comentario_autor_removido" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("2xx sem confirmação e a espera do 429", () => {
  it("200 com corpo vazio: resultado incerto, sem recibo de sucesso", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 200 }));
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "failed",
      error: "resultado_incerto",
      detail: { reason: "resultado_incerto", upstream_status: 200 },
    });
  });

  it("429 guarda o Retry-After para a tela sem prometer reenvio automático", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta({ details: { privateReplyOutcome: "not_sent" } }, 429, { "retry-after": "120" }),
    );
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "limite_do_provedor", upstream_status: 429, retry_after_seconds: 120 },
    });
  });
});

describe("o recibo e o agregador leem o mesmo desfecho", () => {
  it("o motivo esperado sobrevive ao recibo e o run continua failed (a tela troca o selo)", async () => {
    fetchMock.mockResolvedValueOnce(
      resposta({ platformError: { code: 100, error_subcode: 2534023 } }, 400),
    );
    const resultado = await executar();
    const recibo = resultadoParaRecibo(resultado);
    expect(recibo.detail?.reason).toBe("comentario_ja_respondido");
    expect(statusDoRun([resultado])).toBe("failed");
  });
});
describe("estado ATUAL do contato e da organização antes de cada envio", () => {
  it("contato virou pessoal durante a regra: zero chamadas", async () => {
    estado.contacts[0]!.is_personal = true;
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "contato_pessoal" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leitura da ficha do contato falha: falha fechada, zero chamadas", async () => {
    estado.erroContacts = { message: "db down" };
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "failed",
      error: "contato_indisponivel",
      detail: { reason: "contato_indisponivel" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("organização suspensa antes do envio: zero chamadas", async () => {
    estado.organizations[0]!.status = "suspended";
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "org_parada" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("organização suspensa ENTRE duas execuções: a segunda não chama o provedor", async () => {
    const primeira = await executar();
    expect(primeira.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    estado.organizations[0]!.status = "suspended";
    const segunda = await executar();
    expect(segunda).toMatchObject({
      status: "skipped",
      detail: { reason: "org_parada" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leitura da organização falha: falha fechada, zero chamadas", async () => {
    estado.erroOrgs = { message: "db down" };
    const resultado = await executar();
    expect(resultado).toMatchObject({
      status: "failed",
      error: "org_indisponivel",
      detail: { reason: "org_indisponivel" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("primeira leitura do contato e o texto renderizado", () => {
  it("contexto sem ficha (primeira leitura falhou), mesmo com ficha no banco: NÃO envia", async () => {
    estado.contacts[0]!.name = "Cliente Banco";
    const resultado = await executar(CONFIG, ctx({ context: {} }));
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "no_contact" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("contexto só com id, ficha atual com nome: o texto sai completo", async () => {
    estado.contacts[0]!.name = "Cliente Banco";
    const resultado = await executar(
      CONFIG,
      ctx({ context: { contact: { id: CONTACT } } }),
    );
    expect(resultado.status).toBe("success");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).message).toBe(
      "Oi Cliente, mandei o link no seu direct.",
    );
  });
});

describe("nome registrado e apelido do canal são campos distintos", () => {
  it("{{contact.display_name}} usa o apelido, e {{contact.name}} usa o registro", async () => {
    estado.contacts[0]!.name = "Ana Silva";
    estado.contacts[0]!.display_name = "Aninha";
    usarTemplate("Oi {{contact.display_name}}! / {{contact.name}}");
    const resultado = await executar(
      { template: "Oi {{contact.display_name}}! / {{contact.name}}" },
      ctx({
        context: {
          contact: { id: CONTACT, name: "Ana Silva", display_name: "Aninha" },
        },
      }),
    );
    expect(resultado.status).toBe("success");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).message).toBe("Oi Aninha! / Ana Silva");
  });
});


describe("a regra ainda existe e está ativa no momento de falar com o provedor", () => {
  it("regra desativada depois do match: zero chamadas e motivo visível", async () => {
    estado.rules[0]!.is_active = false;
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "regra_parada" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("regra removida depois do match: zero chamadas e motivo próprio", async () => {
    estado.rules = [];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "regra_nao_encontrada" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ação removida da regra: zero chamadas e motivo próprio", async () => {
    estado.rules[0]!.actions = [{ type: "add_tag", config: {} }];
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "regra_sem_acao" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leitura da regra falha: falha fechada, zero chamadas", async () => {
    estado.erroRules = { message: "db down" };
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "failed", detail: { reason: "regra_indisponivel" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("campo limpo na ficha atual vence o valor antigo do contexto", () => {
  it.each([
    ["display_name", "{{contact.display_name}}", "ApelidoAntigo"],
    ["name", "{{contact.name}}", "NomeAntigo"],
    ["phone_number", "{{telefone}}", "+5511999999999"],
    ["email", "{{email}}", "cleared@example.test"],
  ] as const)("campo %s limpo não volta a sair", async (campo, template, antigo) => {
    const contexto = ctx();
    (contexto.context.contact as Record<string, unknown>)[campo] = antigo;
    estado.contacts[0]![campo] = null;
    usarTemplate(template);
    const resultado = await executar({ template }, contexto);
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "texto_da_resposta_vazio" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a segunda execução do MESMO evento é recusada pelo limite do provedor", () => {
  it("primeira sucesso, segunda 2534023: duas tentativas, uma só resposta e nada de sucesso na segunda", async () => {
    fetchMock
      .mockResolvedValueOnce(resposta({ status: "success", messageId: "dm-1", commentId: COMENTARIO }))
      .mockResolvedValueOnce(
        resposta({ error: { code: 2534023, error_subcode: 2534023, message: "Já respondido" } }, 400),
      );
    const primeira = await executar();
    const segunda = await executar();
    expect(primeira.status).toBe("success");
    expect(segunda).toMatchObject({
      status: "skipped",
      detail: { reason: "comentario_ja_respondido" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});


describe("a regra é relida no fim, não no começo", () => {
  it("desativada durante a primeira leitura de channel_comments: não envia", async () => {
    estado.aoLerComments = () => {
      estado.rules[0]!.is_active = false;
    };
    const resultado = await executar();
    expect(resultado).toMatchObject({ status: "skipped", detail: { reason: "regra_parada" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("texto trocado no mesmo slot durante a leitura: envia o texto atual, nunca o antigo", async () => {
    estado.aoLerComments = () => usarTemplate("Texto novo");
    const resultado = await executar({ template: "Texto antigo" });
    expect(resultado.status).toBe("success");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).message).toBe("Texto novo");
  });
});

describe("a regra atual ainda precisa aceitar este comentário", () => {
  it.each([
    ["post e palavra", { trigger_config: { posts: ["other-post"], palavras: ["OUTRA"] } }],
    ["post", { trigger_config: { posts: ["other-post"], palavras: ["QUERO"] } }],
    ["palavra", { trigger_config: { posts: [POST], palavras: ["OUTRA"] } }],
    ["gatilho", { trigger_event: "lead.created" }],
    ["condição", { conditions: [{ field: "contact.name", op: "eq", value: "Outra" }] }],
  ] as const)("troca de %s e texto entre seleção e envio", async (_, edicao) => {
    estado.aoLerComments = () => {
      Object.assign(estado.rules[0]!, edicao);
      usarTemplate("CUPOM-OUTRA");
    };
    const resultado = await executar();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({
      status: "skipped",
      detail: { reason: "regra_nao_aplicavel" },
    });
  });

  it("a condição compara a ficha atual, mesmo quando o contexto ainda casa", async () => {
    estado.rules[0]!.conditions = [{ field: "contact.name", op: "eq", value: "Ana Souza" }];
    estado.contacts[0]!.name = "Bia";
    await executar();
    expect(fetchMock).not.toHaveBeenCalled();
    estado.contacts[0]!.name = "Ana Souza";
    await executar();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

it.each([null, "ilegível"])(
  "sem data verificável (%s) não presume uma janela aberta",
  async (data) => {
    estado.comments = [linhaDoComentario({ comment_created_at: data })];
    expect(await executar()).toMatchObject({ detail: { reason: "data_do_comentario_invalida" } });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("cada preparo observa bloqueio, liberação e novo bloqueio", async () => {
  for (const bloqueado of [false, true, false, true]) {
    estado.contacts[0]!.is_blocked = bloqueado;
    const resultado = await executar();
    expect(resultado.status).toBe(bloqueado ? "skipped" : "success");
  }
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
