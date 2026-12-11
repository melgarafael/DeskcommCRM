import { beforeEach, describe, expect, it, vi } from "vitest";

const downloadMock = vi.fn();
const storageFromMock = vi.fn(() => ({ download: downloadMock }));
const updateEqMock = vi.fn();
const updateFilterMock = vi.fn();
let updateError: { message: string } | null = null;
let updateRejection: Error | null = null;
const messageRow = {
  id: "msg1",
  organization_id: "org1",
  type: "audio" as string,
  media_mime: "audio/ogg",
  media_storage_path: "org1/conv1/msg1.ogg" as string | null,
  media_derived_status: null as string | null,
  direction: "inbound" as string,
};

/**
 * O dublê PRECISA saber em que tabela está.
 *
 * A versão anterior devolvia `messageRow` para qualquer `from(...)` e encadeava
 * exatamente dois `.eq`. Isso a tornava frágil nos dois eixos: o worker passou a
 * consultar `ai_purpose_bindings` (com três filtros) e o stub quebrava no
 * terceiro `.eq` — falha que aparece como "status error" e aponta para o lugar
 * errado. O Proxy devolve o chain para qualquer filtro, e a linha vem por
 * tabela: mensagem para `messages`, NENHUM binding para `ai_purpose_bindings`
 * (o caso "ninguém configurou nada", que é o comportamento anterior que estes
 * casos existem para preservar).
 */
let bindingDeVisao: { provider: string; model_id: string; credential_id: string | null } | null = null;

/**
 * A Central: o que ela JÁ TEM aberto, e o que o worker manda inserir.
 *
 * `agent_inbox_items` devolve `null` no select, e não `messageRow`: o dedupe de
 * `avisarMidiaNaoLida` desiste quando acha item aberto, então um dublê que
 * devolve linha para qualquer tabela faria o aviso NUNCA ser inserido — com o
 * teste passando por não ter exercitado nada.
 */
const avisoAbertoNaCentral: Record<string, unknown> | null = null;

/** Versão publicada com `video_frames_enabled` — null = leitura de vídeo desligada (o padrão). */
let agenteComVideo: Record<string, unknown> | null = { id: "v1" };
const inboxInsertMock = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linha =
        tabela === "ai_purpose_bindings"
          ? bindingDeVisao
          : tabela === "agent_inbox_items"
            ? avisoAbertoNaCentral
            : tabela === "ai_agent_versions"
              ? agenteComVideo
              : messageRow;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const terminais: any = {
        maybeSingle: async () => ({ data: linha, error: null }),
        single: async () => ({ data: linha, error: null }),
        insert: async (row: Record<string, unknown>) => {
          if (tabela === "agent_inbox_items") inboxInsertMock(row);
          return { error: null };
        },
        update: (patch: Record<string, unknown>) => {
          updateEqMock(patch);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const chain: any = new Proxy(
            {
              eq: (coluna: string, valor: unknown) => {
                updateFilterMock(coluna, valor);
                return chain;
              },
              neq: () => chain,
              select: () => chain,
              then: (onFulfilled: (v: unknown) => void, onRejected?: (e: unknown) => void) => {
                const p = updateRejection
                  ? Promise.reject(updateRejection)
                  : Promise.resolve({ data: [messageRow], error: updateError });
                return p.then(onFulfilled, onRejected);
              },
            },
            { get: (alvo, prop) => (prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain) },
          );
          return chain;
        },
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: linha ? [linha] : [], error: null }).then(resolve),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = new Proxy(terminais, {
        get: (alvo, prop) =>
          prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain,
      });
      return chain;
    },
    storage: { from: storageFromMock },
  }),
}));

vi.mock("@/lib/messaging/media/derive", () => ({
  deriveMediaText: vi.fn(async () => "transcrição do áudio real"),
}));

// resolveOrgLlmConfig e generateText mockados: o worker precisa de credencial p/
// montar as deps, mas o teste não exercita rede.
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: vi.fn(async () => ({
    provider: "openai",
    apiKey: "sk-test",
    defaultModel: "gpt-5",
    params: {},
    enabledModels: [],
    orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
    orcamentoIndisponivelPorque: null,
    baseUrl: null,
    visionModels: [],
  })),
}));

import { deriveMessageMedia, MARCADOR_NAO_LIDA } from "@/workers/media-derive-worker";
import { PdfExtractError } from "@/lib/ai/rag/extractors/pdf";
import { deriveMediaText } from "@/lib/messaging/media/derive";
import { DETALHE_TECNICO } from "@/lib/event-log/aviso-de-evento-morto";
import { resolveOrgLlmConfig, type OrgLlmConfig } from "@/lib/agent-engine/edge/llm/credentials";
import { logger } from "@/lib/logger";

function configResolvida(over: Partial<OrgLlmConfig> = {}): OrgLlmConfig {
  return {
    provider: "openai",
    apiKey: "sk-test",
    origemDaChave: "credencial_da_organizacao",
    defaultModel: "gpt-5",
    params: {},
    enabledModels: [],
    orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
    orcamentoIndisponivelPorque: null,
    // Coluna nova da credencial do provedor personalizado (#1642): nula aqui
    // como é em todo provedor nativo.
    baseUrl: null,
    visionModels: [],
    ...over,
  };
}

function eventRow(attempts = 0) {
  return {
    id: "ev1",
    organization_id: "org1",
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg1",
    payload: { message_id: "msg1" },
    metadata: {},
    consumed_by: [],
    attempts,
  };
}

describe("deriveMessageMedia", () => {
  beforeEach(() => {
    downloadMock.mockReset().mockResolvedValue({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null });
    storageFromMock.mockClear();
    updateEqMock.mockReset();
    updateFilterMock.mockReset();
    updateError = null;
    updateRejection = null;
    inboxInsertMock.mockReset();
    messageRow.media_derived_status = null;
    messageRow.direction = "inbound";
    messageRow.type = "audio";
    messageRow.media_storage_path = "org1/conv1/msg1.ogg";
    agenteComVideo = { id: "v1" };
    bindingDeVisao = null;
    messageRow.media_mime = "audio/ogg";
    vi.mocked(resolveOrgLlmConfig).mockReset().mockResolvedValue(configResolvida());
    vi.mocked(deriveMediaText).mockReset().mockResolvedValue("transcrição do áudio real");
  });

  it("usa binding da visão quando a organização não tem credencial padrão (#1591)", async () => {
    messageRow.type = "image";
    messageRow.media_mime = "image/jpeg";
    bindingDeVisao = { provider: "openai", model_id: "gpt-4o", credential_id: "cred-vision" };

    // Sem override (padrão da org) rejeita; com override (binding) resolve com sucesso
    vi.mocked(resolveOrgLlmConfig).mockImplementation(async (_pool, _cfg, _orgId, override) => {
      if (override?.credentialId === "cred-vision") {
        return configResolvida({ apiKey: "sk-vision", defaultModel: "gpt-4o" });
      }
      throw new Error("Nenhuma credencial padrão encontrada para a organização");
    });

    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("ok");
    expect(resolveOrgLlmConfig).toHaveBeenCalledTimes(1);
    expect(resolveOrgLlmConfig).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "org1",
      { provider: "openai", credentialId: "cred-vision" },
    );
    expect(deriveMediaText).toHaveBeenCalledWith(
      "image",
      expect.anything(),
      "image/jpeg",
      expect.anything(),
    );
  });

  it("baixa a mídia, deriva e grava ready", async () => {
    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("ok");
    expect(updateEqMock).toHaveBeenCalledWith(
      expect.objectContaining({ media_derived_text: "transcrição do áudio real", media_derived_status: "ready" }),
    );
  });

  it.each(["audio", "image", "document", "video"])(
    "recusa caminho de outra organização antes dos efeitos privilegiados (%s)",
    async (tipo) => {
      messageRow.type = tipo;
      messageRow.media_storage_path = "org2/conversa-alheia/arquivo-privado.ogg";
      const resultado = await deriveMessageMedia(eventRow());
      expect(downloadMock).not.toHaveBeenCalled();
      expect(storageFromMock).not.toHaveBeenCalled();
      expect(deriveMediaText).not.toHaveBeenCalled();
      expect(resolveOrgLlmConfig).not.toHaveBeenCalled();
      expect(updateEqMock).toHaveBeenCalledExactlyOnceWith({ media_derived_status: "skipped" });
      expect(updateFilterMock.mock.calls).toEqual([["id", "msg1"], ["organization_id", "org1"]]);
      expect(inboxInsertMock).not.toHaveBeenCalled();
      expect(resultado).toEqual({
        consumer_key: "media_derive_v1",
        status: "skipped",
        detail: "invalid_media_path",
      });
    },
  );

  it.each([
    "org11/conversa/arquivo.ogg",
    "org1/../org2/arquivo.ogg",
    "org1/conversa/%2e%2e/arquivo.ogg",
    "org1/conversa\\arquivo.ogg",
    "org1//arquivo.ogg",
    "org1/conversa/arquivo.ogg?download=1",
    "org1/conversa/arquivo.ogg#fragmento",
    "org1/conversa/arquivo.ogg ",
  ])("marca só skipped para caminho ambíguo, sem baixar: %s", async (caminho) => {
    messageRow.media_storage_path = caminho;
    const resultado = await deriveMessageMedia(eventRow());
    expect(downloadMock).not.toHaveBeenCalled();
    expect(storageFromMock).not.toHaveBeenCalled();
    expect(deriveMediaText).not.toHaveBeenCalled();
    expect(resolveOrgLlmConfig).not.toHaveBeenCalled();
    expect(updateEqMock).toHaveBeenCalledExactlyOnceWith({ media_derived_status: "skipped" });
    expect(updateFilterMock.mock.calls).toEqual([["id", "msg1"], ["organization_id", "org1"]]);
    expect(inboxInsertMock).not.toHaveBeenCalled();
    expect(resultado).toEqual({
      consumer_key: "media_derive_v1", status: "skipped", detail: "invalid_media_path",
    });
  });

  it.each(["error", "rejection"])("falha ao marcar skipped retorna error sem ecoar a causa externa (%s)", async (falha) => {
    messageRow.media_storage_path = "org2/conversa-alheia/arquivo-privado.ogg";
    const externo = "conteudo-externo-que-nao-deve-aparecer";
    if (falha === "error") updateError = { message: externo };
    else updateRejection = new Error(externo);
    const aviso = vi.spyOn(logger, "warn");
    const erro = vi.spyOn(logger, "error");
    try {
      const resultado = await deriveMessageMedia(eventRow());
      expect(resultado).toEqual({ consumer_key: "media_derive_v1", status: "error", detail: "skip_status_update_failed" });
      expect(JSON.stringify(resultado)).not.toContain(externo);
      expect(updateEqMock).toHaveBeenCalledExactlyOnceWith({ media_derived_status: "skipped" });
      expect(updateFilterMock.mock.calls).toEqual([["id", "msg1"], ["organization_id", "org1"]]);
      expect(downloadMock).not.toHaveBeenCalled();
      expect(storageFromMock).not.toHaveBeenCalled();
      expect(deriveMediaText).not.toHaveBeenCalled();
      expect(resolveOrgLlmConfig).not.toHaveBeenCalled();
      expect(inboxInsertMock).not.toHaveBeenCalled();
      expect(aviso).not.toHaveBeenCalled();
      expect(erro).not.toHaveBeenCalled();
    } finally {
      aviso.mockRestore();
      erro.mockRestore();
    }
  });

  it.each([null, ""])("preserva markSkipped para mídia sem caminho (%s)", async (caminho) => {
    messageRow.media_storage_path = caminho;
    const resultado = await deriveMessageMedia(eventRow());
    expect(downloadMock).not.toHaveBeenCalled();
    expect(storageFromMock).not.toHaveBeenCalled();
    expect(deriveMediaText).not.toHaveBeenCalled();
    expect(resolveOrgLlmConfig).not.toHaveBeenCalled();
    expect(updateEqMock).toHaveBeenCalledExactlyOnceWith({ media_derived_status: "skipped" });
    expect(updateFilterMock.mock.calls).toEqual([["id", "msg1"], ["organization_id", "org1"]]);
    expect(resultado).toEqual({
      consumer_key: "media_derive_v1", status: "skipped", detail: "no media",
    });
  });

  it("preserva o caminho legítimo sem exigir pasta de conversa e ignora org do payload", async () => {
    messageRow.type = "document";
    messageRow.media_mime = "application/pdf";
    messageRow.media_storage_path = "org1/proposta.pdf";
    const evento = eventRow();
    const resultado = await deriveMessageMedia({
      ...evento,
      payload: { ...evento.payload, organization_id: "org2" },
    });
    expect(resultado.status).toBe("ok");
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith("org1/proposta.pdf");
    expect(deriveMediaText).toHaveBeenCalledOnce();
    expect(updateEqMock).toHaveBeenCalledWith(
      expect.objectContaining({ media_derived_status: "ready" }),
    );
  });

  it("pula se já derivado (idempotência)", async () => {
    messageRow.media_derived_status = "ready";
    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("skipped");
    expect(deriveMediaText).not.toHaveBeenCalled();
  });

  it("tipo sem derivado (sticker) → skipped sem baixar", async () => {
    messageRow.type = "sticker";
    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("skipped");
    expect(downloadMock).not.toHaveBeenCalled();
  });

  /**
   * Mídia que o worker PULA de propósito grava `skipped`. Sem a marca o status
   * ficava null para sempre, e o drain — que espera a mídia da CONVERSA —
   * atrasava em até 120s a resposta do texto que o cliente mandou depois.
   */
  it("vídeo com leitura desligada (padrão) → grava skipped, sem baixar", async () => {
    messageRow.type = "video";
    agenteComVideo = null;
    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("skipped");
    expect(downloadMock).not.toHaveBeenCalled();
    expect(updateEqMock).toHaveBeenCalledWith({ media_derived_status: "skipped" });
  });

  it("mensagem sem arquivo no storage → grava skipped", async () => {
    messageRow.media_storage_path = null;
    const r = await deriveMessageMedia(eventRow());
    expect(r.status).toBe("skipped");
    expect(updateEqMock).toHaveBeenCalledWith({ media_derived_status: "skipped" });
  });

  it("erro na derivação marca failed no último attempt", async () => {
    vi.mocked(deriveMediaText).mockRejectedValue(new Error("transcription_503"));
    const r = await deriveMessageMedia(eventRow(4));
    expect(r.status).toBe("error");
    expect(updateEqMock).toHaveBeenCalledWith(
      expect.objectContaining({ media_derived_status: "failed" }),
    );
  });

  /**
   * O `failed` sem marcador deixava o agente ver `[documento]` — "veio um
   * arquivo", sem dizer que a leitura falhou — e responder sobre um conteúdo
   * que ele nunca leu. Medido numa VPS em produção (17/09): PDF de catálogo sem
   * camada de texto, extrator falhou, e o agente disse ao cliente que o material
   * "parece ser de distribuidora/promocional".
   */
  it("a falha permanente entrega ao agente o marcador de mídia não lida", async () => {
    messageRow.type = "document";
    messageRow.media_mime = "application/pdf";
    vi.mocked(deriveMediaText).mockRejectedValue(
      new Error("pdfjs-dist extracted no text (possibly image-only PDF)"),
    );

    await deriveMessageMedia(eventRow(4));

    expect(updateEqMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_derived_text: MARCADOR_NAO_LIDA,
        media_derived_status: "failed",
      }),
    );
  });

  /**
   * DESISTIR CALADO ERA O DESFECHO MAIS COMUM DOS TRÊS.
   *
   * As recusas que o worker sabia explicar — modelo sem visão, provedor
   * indisponível, falta de chave para transcrever — já abriam
   * `midia_nao_lida`, e por isso pareciam cobrir o
   * assunto. A falha que vem de DENTRO da chamada ao modelo estoura como
   * exceção, cai no catch, marcava `failed` e não dizia nada.
   *
   * Medido numa VPS em produção (org real, 14/09): quatro imagens JPEG com
   * `media_derived_status='failed'`, os quatro eventos mortos em `event_log`
   * com "The model `claude-sonnet-5` does not exist or you do not have access
   * to it", e a Central com ZERO avisos de mídia.
   */

  describe("a falha permanente avisa a Central", () => {
    const RECUSA_DO_PROVEDOR =
      "The model `claude-sonnet-5` does not exist or you do not have access to it.";

    it("no último attempt abre `midia_nao_lida` com a frase do provedor", async () => {
      messageRow.type = "image";
      messageRow.media_mime = "image/jpeg";
      vi.mocked(deriveMediaText).mockRejectedValue(new Error(RECUSA_DO_PROVEDOR));

      await deriveMessageMedia(eventRow(4));

      expect(inboxInsertMock, "falhou de vez e não avisou ninguém").toHaveBeenCalledTimes(1);
      const aviso = inboxInsertMock.mock.calls[0]![0] as Record<string, unknown>;
      expect(aviso).toMatchObject({
        organization_id: "org1",
        kind: "midia_nao_lida",
        severity: "warn",
      });
      // A frase do PROVEDOR precisa chegar: é ela que distingue "chave errada"
      // de "modelo que sua conta não assina" — duas ações diferentes.
      expect(String(aviso.body)).toContain("claude-sonnet-5");
      // E o tipo tem que ser o que o operador chama de "isto", não `msg.type`.
      expect(String(aviso.title)).toContain("imagem");
      // O turno que já correu seguiu sem o texto — isso o aviso continua
      // dizendo. O que mudou é o DEPOIS: `markFailed` grava o marcador, então
      // do próximo turno em diante o agente sabe que houve arquivo ilegível.
      expect(String(aviso.body)).toContain("O conteúdo do arquivo não chegou ao agente.");
      expect(String(aviso.body)).toContain("responde avisando");
      // E a frase do provedor vem no FIM, rotulada: é inglês de API, e quem lê
      // a Central não programa.
      const corpo = String(aviso.body);
      const rotulo = corpo.indexOf(DETALHE_TECNICO);
      expect(rotulo, "a frase do provedor sem o rótulo de detalhe técnico").toBeGreaterThan(0);
      expect(corpo.slice(0, rotulo)).not.toContain("does not exist");
      expect(corpo.slice(rotulo)).toContain(RECUSA_DO_PROVEDOR);
    });

    // #5585: o aviso diz "o cliente enviou" e "o agente responde avisando". No
    // áudio que a equipe gravou nenhuma das duas é verdade; a falha fica na linha.
    it("áudio que NÓS enviamos falha de vez sem abrir aviso na Central", async () => {
      messageRow.direction = "outbound";
      vi.mocked(deriveMediaText).mockRejectedValue(new Error(RECUSA_DO_PROVEDOR));

      await deriveMessageMedia(eventRow(4));

      expect(inboxInsertMock, "áudio da equipe abriu aviso de mídia do cliente").not.toHaveBeenCalled();
      expect(updateEqMock).toHaveBeenCalledWith(expect.objectContaining({ media_derived_status: "failed" }));
    });

    it("tentativa que ainda VAI tentar de novo não avisa (controle)", async () => {
      // Sem este controle, o caso acima passaria com o worker avisando a cada
      // tentativa — cinco avisos por mídia, que é como a Central deixa de ser lida.
      messageRow.type = "image";
      vi.mocked(deriveMediaText).mockRejectedValue(new Error(RECUSA_DO_PROVEDOR));

      await deriveMessageMedia(eventRow(0));

      expect(inboxInsertMock, "avisou antes de desistir").not.toHaveBeenCalled();
    });

    it("derivação que dá certo não avisa nada (controle)", async () => {
      await deriveMessageMedia(eventRow(4));
      expect(inboxInsertMock).not.toHaveBeenCalled();
    });
  });

  /**
   * ─── PDF ESCANEADO NÃO É FALHA CRÍTICA (#4889) ────────────────────────────
   *
   * O extrator marca o caso de duas formas: `motivo: "sem_texto"` quando o PDF
   * abriu inteiro e não tem letra selecionável, `"falha"` quando a engine não
   * conseguiu ler. Até aqui o worker só olhava a exceção, então os dois
   * custavam o mesmo: cinco tentativas, aviso "a leitura deu erro em todas as
   * tentativas" e um `event_dead` aberto — que, pelo índice único da migration
   * 0491, ocupa a única vaga da organização e esconde a falha seguinte.
   *
   * Medido no dublê: ZERO inserts em `agent_inbox_items` e `skipped` já na
   * PRIMEIRA tentativa. Se alguém apagar o tratamento novo, o `status` volta a
   * ser `error` e a Central recebe um aviso que ninguém pode resolver.
   */
  describe("PDF sem texto selecionável (escaneado)", () => {
    const SEM_TEXTO = "pdfjs-dist extracted no text (possibly image-only PDF)";
    const MOTIVO = "o PDF não tem texto selecionável (é escaneado ou só imagem)";

    beforeEach(() => {
      messageRow.type = "document";
      messageRow.media_mime = "application/pdf";
      messageRow.media_storage_path = "org1/proposta-escaneada.pdf";
    });

    it.each([0, 4])(
      "encerra como skipped e grava failed com a razão, sem avisar a Central (attempts=%s)",
      async (attempts) => {
        vi.mocked(deriveMediaText).mockRejectedValue(
          new PdfExtractError(SEM_TEXTO, undefined, "sem_texto"),
        );
        const erro = vi.spyOn(logger, "error");
        try {
          const r = await deriveMessageMedia(eventRow(attempts));

          expect(r).toEqual({
            consumer_key: "media_derive_v1",
            status: "skipped",
            detail: "pdf_sem_texto",
          });
          // O turno seguinte precisa saber que existe arquivo ilegível — é o
          // mesmo marcador das demais falhas terminais.
          expect(updateEqMock).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              media_derived_text: MARCADOR_NAO_LIDA,
              media_derived_status: "failed",
              metadata: { media_derived_motivo: MOTIVO },
            }),
          );
          // E a Central fica limpa: nada há para o operador consertar num PDF
          // que o cliente mandou escaneado.
          expect(inboxInsertMock, "PDF escaneado abriu aviso na Central").not.toHaveBeenCalled();
          // Nem "falhou de vez": a derivação terminou, não desistiu.
          expect(erro).not.toHaveBeenCalled();
        } finally {
          erro.mockRestore();
        }
      },
    );

    it("falha ao gravar o desfecho devolve error, sem avisar a Central", async () => {
      // Sugerido por @xofrd na #4889. O dublê ignora o retorno de
      // `updateEqMock`: quem decide o `{ error }` do update é `updateError`
      // (zerado no beforeEach de fora).
      vi.mocked(deriveMediaText).mockRejectedValue(
        new PdfExtractError(SEM_TEXTO, undefined, "sem_texto"),
      );
      updateError = { message: "db fora" };

      const r = await deriveMessageMedia(eventRow(0));

      expect(r).toEqual({
        consumer_key: "media_derive_v1",
        status: "error",
        detail: "failed_status_update_failed",
      });
      expect(inboxInsertMock).not.toHaveBeenCalled();
    });

    it("erro REAL de extração (motivo falha) continua tentando e avisa na última", async () => {
      // O controle que dá sentido ao caso acima: o mesmo `PdfExtractError`,
      // com o outro motivo, tem de seguir o caminho de sempre.
      vi.mocked(deriveMediaText).mockRejectedValue(
        new PdfExtractError("pdfjs-dist failed to extract text from the PDF", new Error("boom"), "falha"),
      );

      const r = await deriveMessageMedia(eventRow(4));

      expect(r.status).toBe("error");
      expect(inboxInsertMock, "o erro real deixou de avisar").toHaveBeenCalledTimes(1);
      expect(updateEqMock).toHaveBeenCalledWith(
        expect.objectContaining({
          media_derived_status: "failed",
          metadata: expect.objectContaining({
            media_derived_motivo: expect.stringContaining("falhou em todas as tentativas"),
          }),
        }),
      );
    });

    it("erro REAL de extração numa tentativa intermediária não avisa nem encerra", async () => {
      vi.mocked(deriveMediaText).mockRejectedValue(
        new PdfExtractError("pdfjs-dist failed to extract text from the PDF", undefined, "falha"),
      );

      const r = await deriveMessageMedia(eventRow(1));

      expect(r.status).toBe("error");
      expect(inboxInsertMock).not.toHaveBeenCalled();
    });
  });
});
