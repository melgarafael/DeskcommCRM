/**
 * FALTA DE CREDENCIAL FALHA NA PRIMEIRA — NÃO EM CINCO (#5862).
 *
 * ─── O defeito que estes casos prendem ──────────────────────────────────────
 *
 * Organização com `settings.llm` apontando para um provedor sem chave: o worker
 * chamava `resolveOrgLlmConfig`, tomava `LlmNotConfiguredError` e, para imagem,
 * deixava o erro subir. O handler devolvia `error`, o dreno reagendava em 2^n
 * minutos e só na QUINTA tentativa gravava `failed` e avisava. Enquanto isso
 * `media_derived_status` ficava nulo, a régua do turno contava a mídia como
 * pendente e a resposta esperava o teto de 120s. Medido em produção
 * (CRM 1.140.0): 2min16s a 2min30s por foto, contra 20s de texto e áudio, e
 * nenhum item na Central.
 *
 * O que muda: configuração ausente é desfecho na PRIMEIRA passada — `failed`
 * com motivo, aviso na Central e `skipped` para o dreno não reagendar. O que
 * NÃO muda: áudio e vídeo continuam caindo na escada de transcrição de hoje, e
 * erro de rede continua retentável.
 */
import type pg from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { midiaDerivavelPendente } from "@/lib/agent-engine/edge/crm/midia-derivavel";
import { traduzir } from "@/lib/i18n/dicionario";
import { DETALHE_CREDENCIAL_AUSENTE } from "@/lib/event-log/erro-de-configuracao";

type Linha = Record<string, unknown>;

const estado = {
  /** `messages`, por organização — é o que faz o caso de duas orgs valer. */
  mensagens: [] as Linha[],
  conversas: [] as Linha[],
  binding: null as Linha | null,
  versaoPublicada: null as Linha | null,
  atualizacoes: [] as Linha[],
  inseridos: [] as Linha[],
};

const downloadMock = vi.fn();

/**
 * Dublê do admin: a linha de `messages` só aparece quando o filtro de
 * `organization_id` da consulta casa com a dela. É essa a guarda que impede a
 * org A de ler (ou avisar sobre) a mídia da org B.
 */
function criarAdmin() {
  return {
    from(tabela: string) {
      const filtros = new Map<string, unknown>();
      let patch: Linha | null = null;
      let modo: "select" | "update" | "insert" = "select";

      const resolver = (): { data: unknown; error: { message: string } | null } => {
        switch (tabela) {
          case "messages": {
            if (modo === "update") {
              estado.atualizacoes.push({ ...patch, __filtros: Object.fromEntries(filtros) });
              return { data: [{ id: "msg1" }], error: null };
            }
            const id = filtros.get("id");
            const org = filtros.get("organization_id");
            const achada = estado.mensagens.find((m) => m.id === id && m.organization_id === org);
            return { data: achada ?? null, error: null };
          }
          case "ai_purpose_bindings":
            return { data: estado.binding, error: null };
          case "ai_agent_versions":
            return { data: estado.versaoPublicada, error: null };
          case "conversations":
            return { data: estado.conversas[0] ?? null, error: null };
          case "agent_inbox_items":
            // Nenhum aviso aberto: o dedupe deixa inserir.
            return { data: null, error: null };
          default:
            return { data: null, error: null };
        }
      };

      const cadeia: Linha = {
        select: () => cadeia,
        eq: (coluna: string, valor: unknown) => {
          filtros.set(coluna, valor);
          return cadeia;
        },
        neq: () => cadeia,
        is: () => cadeia,
        filter: () => cadeia,
        or: () => cadeia,
        order: () => cadeia,
        limit: () => cadeia,
        maybeSingle: async () => resolver(),
        single: async () => resolver(),
        update: (p: Linha) => {
          modo = "update";
          patch = p;
          return cadeia;
        },
        insert: async (linha: Linha) => {
          if (tabela === "agent_inbox_items") estado.inseridos.push(linha);
          return { error: null };
        },
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve(resolver()).then(ok, falha),
      };
      return cadeia;
    },
    storage: {
      from: () => ({
        download: downloadMock,
      }),
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => criarAdmin() }));

const deriveMock = vi.fn(async () => "descrição da imagem");
vi.mock("@/lib/messaging/media/derive", () => ({ deriveMediaText: deriveMock }));

const resolveOrgLlmConfigMock = vi.fn();
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: resolveOrgLlmConfigMock,
}));

const {
  deriveMessageMedia,
  MOTIVO_SEM_CREDENCIAL,
  CONSEQUENCIA_SEM_CREDENCIAL,
  ORIENTACAO_SEM_CREDENCIAL,
} = await import("@/workers/media-derive-worker");

function mensagem(over: Linha = {}): Linha {
  return {
    id: "msg1",
    organization_id: "orgA",
    conversation_id: "convA",
    type: "image",
    media_mime: "image/jpeg",
    media_storage_path: "orgA/convA/msg1.jpg",
    media_derived_status: null,
    metadata: {},
    direction: "inbound",
    sent_via: "whatsapp",
    created_at: "2026-12-07T01:36:42.000Z",
    ...over,
  };
}

function evento(attempts = 0, org = "orgA"): Linha {
  return {
    id: "ev1",
    organization_id: org,
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg1",
    payload: { message_id: "msg1" },
    metadata: {},
    consumed_by: [],
    attempts,
  };
}

/** O `name` de `LlmNotConfiguredError`; o vínculo com a classe real está em
 *  `tests/unit/erro-de-configuracao.test.ts`. */
function semCredencial(): Error {
  const erro = new Error(
    "org sem credencial LLM utilizável — cadastre uma chave BYOK ativa/validada",
  );
  erro.name = "llm_not_configured";
  return erro;
}

function ultimaAtualizacao(): Linha {
  return estado.atualizacoes[estado.atualizacoes.length - 1] ?? {};
}

beforeEach(() => {
  estado.mensagens = [mensagem()];
  estado.conversas = [];
  estado.binding = null;
  estado.versaoPublicada = null;
  estado.atualizacoes = [];
  estado.inseridos = [];
  downloadMock.mockReset().mockResolvedValue({
    data: new Blob([new Uint8Array([1, 2, 3])]),
    error: null,
  });
  deriveMock.mockReset().mockResolvedValue("descrição da imagem");
  resolveOrgLlmConfigMock.mockReset();
});

describe("imagem e documento sem credencial: desfecho na PRIMEIRA passada", () => {
  it.each(["image", "document"])(
    "a %s termina em failed com motivo e aviso na Central, na primeira tentativa",
    async (tipo) => {
      estado.mensagens = [
        mensagem({
          type: tipo,
          media_mime: tipo === "document" ? "application/pdf" : "image/jpeg",
          media_storage_path: `orgA/convA/msg1.${tipo === "document" ? "pdf" : "jpg"}`,
        }),
      ];
      resolveOrgLlmConfigMock.mockRejectedValue(semCredencial());

      const r = await deriveMessageMedia(evento(0) as never);

      // `skipped` = o dreno NÃO reagenda. `attempts` 0 é a primeira passada: é
      // aqui que o defeito custava as cinco tentativas da escada de 2^n.
      expect(r).toEqual({
        consumer_key: "media_derive_v1",
        status: "skipped",
        detail: DETALHE_CREDENCIAL_AUSENTE,
      });
      // Uma atualização, não cinco: `failed` já na primeira e com o motivo.
      expect(estado.atualizacoes).toHaveLength(1);
      expect(ultimaAtualizacao()).toMatchObject({
        media_derived_status: "failed",
        metadata: { media_derived_motivo: MOTIVO_SEM_CREDENCIAL },
      });
      // O turno lê `failed` como terminal: deixa de esperar a leitura.
      expect(ultimaAtualizacao().__filtros).toMatchObject({
        id: "msg1",
        organization_id: "orgA",
      });
      // E o operador é avisado NA HORA, com o lugar de consertar.
      expect(estado.inseridos).toHaveLength(1);
      const aviso = estado.inseridos[0]!;
      expect(aviso).toMatchObject({
        organization_id: "orgA",
        kind: "midia_nao_lida",
        severity: "warn",
      });
      expect(String(aviso.title)).toContain(tipo === "image" ? "imagem" : "documento");
      expect(String(aviso.body)).toContain(MOTIVO_SEM_CREDENCIAL);
      expect(String(aviso.body)).toContain(CONSEQUENCIA_SEM_CREDENCIAL);
      expect(String(aviso.body)).toContain(ORIENTACAO_SEM_CREDENCIAL);
      // Nada foi ao modelo — não há provedor para chamar.
      expect(deriveMock).not.toHaveBeenCalled();
    },
  );

  it("a falta de credencial que aparece DENTRO da derivação também falha na primeira", async () => {
    resolveOrgLlmConfigMock.mockResolvedValue({
      provider: "openai",
      apiKey: "sk-test",
      origemDaChave: "credencial_da_organizacao",
      defaultModel: "gpt-5",
      params: {},
      enabledModels: [],
      orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
      orcamentoIndisponivelPorque: null,
      baseUrl: null,
      visionModels: [],
    });
    // Binding de visão que existe e não tem chave: a resolução de dentro da
    // chamada de visão devolve o mesmo erro, e antes ele custava 5 tentativas.
    deriveMock.mockRejectedValue(semCredencial());

    const r = await deriveMessageMedia(evento(0) as never);

    expect(r.detail).toBe(DETALHE_CREDENCIAL_AUSENTE);
    expect(ultimaAtualizacao()).toMatchObject({ media_derived_status: "failed" });
    expect(estado.inseridos).toHaveLength(1);
  });

  it("erro de rede continua retentável e NÃO avisa na primeira", async () => {
    estado.mensagens = [mensagem()];
    resolveOrgLlmConfigMock.mockResolvedValue({
      provider: "openai",
      apiKey: "sk-test",
      origemDaChave: "credencial_da_organizacao",
      defaultModel: "gpt-5",
      params: {},
      enabledModels: [],
      orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
      orcamentoIndisponivelPorque: null,
      baseUrl: null,
      visionModels: [],
    });
    deriveMock.mockRejectedValue(new Error("503 Service Unavailable"));

    const r = await deriveMessageMedia(evento(0) as never);

    // `error` = nova tentativa com a espera de hoje. O controle é o par do caso
    // acima: sem ele, "marcar tudo como permanente" passaria verde.
    expect(r).toEqual({
      consumer_key: "media_derive_v1",
      status: "error",
      detail: "503 Service Unavailable",
    });
    expect(estado.atualizacoes).toHaveLength(0);
    expect(estado.inseridos).toHaveLength(0);
  });
});

describe("áudio e vídeo mantêm a escada de transcrição de hoje", () => {
  it("áudio sem credencial segue pela escada e transcreve, sem o desfecho novo", async () => {
    estado.mensagens = [
      mensagem({
        type: "audio",
        media_mime: "audio/ogg",
        media_storage_path: "orgA/convA/msg1.ogg",
      }),
    ];
    resolveOrgLlmConfigMock.mockRejectedValue(semCredencial());

    const r = await deriveMessageMedia(evento(0) as never);

    // A escada não acha ninguém que ouça (sem chave da instalação, sem OpenAI,
    // sem modelo de conversa) e o desfecho é o de SEMPRE: `failed` com o motivo
    // DA ESCADA e `transcricao_indisponivel` no recibo — nunca o texto novo.
    expect(r).toEqual({
      consumer_key: "media_derive_v1",
      status: "ok",
      detail: "transcricao_indisponivel: nada",
    });
    expect(String(r.detail)).toMatch(/^transcricao_indisponivel/);
    expect(deriveMock).not.toHaveBeenCalled();
    expect(JSON.stringify(estado.atualizacoes)).not.toContain(MOTIVO_SEM_CREDENCIAL);
    expect(
      String(ultimaAtualizacao().metadata && JSON.stringify(ultimaAtualizacao().metadata)),
    ).toContain("modelo de conversa");
    // E o aviso é o da escada ("cadastre a chave do provedor de conversa"), não
    // o do desfecho novo.
    expect(estado.inseridos).toHaveLength(1);
    expect(String(estado.inseridos[0]!.body)).not.toContain(MOTIVO_SEM_CREDENCIAL);
  });

  it("vídeo sem credencial chega até a derivação pela escada (não encerra antes)", async () => {
    estado.versaoPublicada = { id: "v1" };
    estado.mensagens = [
      mensagem({
        type: "video",
        media_mime: "video/mp4",
        media_storage_path: "orgA/convA/msg1.mp4",
      }),
    ];
    resolveOrgLlmConfigMock.mockRejectedValue(semCredencial());

    const r = await deriveMessageMedia(evento(0) as never);

    expect(deriveMock).toHaveBeenCalledOnce();
    expect(r).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
  });
});

describe("duas organizações no mesmo dreno", () => {
  it("o evento da org A não abre aviso para a mídia da org B", async () => {
    // A mensagem é da orgB; o evento diz orgA (payload de outra org, ou linha
    // vazada). A consulta filtra por organização e não acha nada: nem baixa,
    // nem grava, nem avisa — a Central de A não recebe nada de B.
    estado.mensagens = [
      mensagem({ organization_id: "orgB", media_storage_path: "orgB/convB/msg1.jpg" }),
    ];
    resolveOrgLlmConfigMock.mockRejectedValue(semCredencial());

    const r = await deriveMessageMedia(evento(0, "orgA") as never);

    expect(r).toEqual({ consumer_key: "media_derive_v1", status: "skipped", detail: "no media" });
    expect(downloadMock).not.toHaveBeenCalled();
    expect(estado.atualizacoes).toHaveLength(0);
    expect(estado.inseridos).toHaveLength(0);
  });

  it("o aviso sai com a organização do evento, nunca com a do payload", async () => {
    estado.mensagens = [mensagem()];
    resolveOrgLlmConfigMock.mockRejectedValue(semCredencial());

    const ev = { ...evento(0, "orgA"), payload: { message_id: "msg1", organization_id: "orgB" } };
    await deriveMessageMedia(ev as never);

    expect(estado.inseridos).toHaveLength(1);
    expect(estado.inseridos[0]).toMatchObject({ organization_id: "orgA" });
    expect(ultimaAtualizacao().__filtros).toMatchObject({ organization_id: "orgA" });
  });
});

describe("a régua do turno solta a mídia que já falhou", () => {
  /** Pool de mentira: a consulta devolve a linha que o Postgres devolveria. */
  function poolCom(linha: { type: string; media_derived_status: string | null }) {
    return {
      query: async () => ({ rows: [{ ...linha, quando: "2026-12-07T01:36:42.000Z" }] }),
    } as unknown as pg.Pool;
  }

  it("status `failed` (o desfecho novo) não é mais pendente: o turno não espera", async () => {
    const pendente = await midiaDerivavelPendente(
      poolCom({ type: "image", media_derived_status: "failed" }),
      {
        organizationId: "orgA",
        conversationId: "convA",
      },
    );
    expect(pendente).toBeNull();
  });

  it("status nulo (o que ficava antes do conserto) segue pendente — controle", async () => {
    const pendente = await midiaDerivavelPendente(
      poolCom({ type: "image", media_derived_status: null }),
      {
        organizationId: "orgA",
        conversationId: "convA",
      },
    );
    expect(pendente).toMatchObject({ type: "image", status: null });
  });
});

/**
 * AS TRÊS FRASES DO AVISO SÃO CHAVES DO DICIONÁRIO.
 *
 * A Central grava o texto já traduzido no idioma da organização, então uma
 * frase que não está em `lib/i18n/avisos-da-central.ts` chega em PORTUGUÊS para
 * quem opera em espanhol — e nada quebra, nem o teste da tela. Este caso é o
 * que transforma "esqueci a tradução" em vermelho, e cobre exatamente os três
 * textos que o desfecho novo escreve.
 */
describe("o texto do aviso existe em pt-BR e em espanhol", () => {
  it.each([
    ["motivo", MOTIVO_SEM_CREDENCIAL],
    ["consequência", CONSEQUENCIA_SEM_CREDENCIAL],
    ["orientação", ORIENTACAO_SEM_CREDENCIAL],
  ])("%s: pt-BR devolve a chave, espanhol traduz", (_rotulo, chave) => {
    // pt-BR é a própria chave: byte a byte o texto de antes.
    expect(traduzir(chave, "pt-BR")).toBe(chave);
    // Sem entrada no dicionário, `traduzir` devolve a chave — o teste falha.
    expect(traduzir(chave, "es")).not.toBe(chave);
  });
});
