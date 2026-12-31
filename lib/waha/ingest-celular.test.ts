import { beforeEach, describe, expect, it, vi } from "vitest";

// ingest.ts importa @/lib/audit (→ supabase/server → validação de env);
// o mock corta a cadeia sem tocar no que está sob teste.
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

// #5179: a pausa é o EFEITO que os casos da prospecção medem (chamou ou não
// chamou). O resto do módulo continua real — `pausarIaDuravelmente` (o `#off`)
// não é o caminho medido aqui.
vi.mock("@/lib/escalacao/atendimento-manual", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/escalacao/atendimento-manual")>();
  return { ...real, pausarIaPorAtendimentoManual: vi.fn(async () => true) };
});

import { audit } from "@/lib/audit";
import { pausarIaPorAtendimentoManual } from "@/lib/escalacao/atendimento-manual";
import { conferirContratoWaha, lerRoteamentoWaha } from "@/lib/waha/envelope";
import { dispatchWahaEvent, parseChatId, type WahaEnvelope, type WahaPayload } from "@/lib/waha/ingest";

const pausa = vi.mocked(pausarIaPorAtendimentoManual);


/**
 * A MENSAGEM QUE O DONO DIGITA NO CELULAR TEM QUE CHEGAR NO CRM.
 *
 * Sintoma relatado numa instalação real: o atendente responde pelo WhatsApp do
 * próprio celular e a conversa no CRM não mostra nada — sem erro em lugar
 * nenhum, porque o webhook devolve 200. As mensagens enviadas pelo composer e
 * pela IA apareciam (essas nascem no banco ANTES do webhook), o que fazia o
 * defeito parecer "às vezes some".
 *
 * ⚠️ O TESTE ENTRA PELO CAMINHO DE PRODUÇÃO (`dispatchWahaEvent`). O handler do
 * caso, `handleOutboundFromUserPhone`, é privado: chamá-lo direto provaria a
 * função e mentiria sobre o roteamento — é o roteador que os dois route
 * handlers de webhook chamam, e é onde `fromMe` decide o ramo.
 *
 * O duplo de admin implementa a ÚNICA regra de banco que o desfecho depende: o
 * unique (organization_id, external_id). Sem ela, o teste do eco passaria por
 * não ter constraint nenhuma para violar.
 */

interface LinhaMessage {
  id: string;
  organization_id: string;
  external_id: string | null;
  direction?: string;
  body?: string | null;
  sent_via?: string;
  [k: string]: unknown;
}

interface Duplo {
  admin: unknown;
  messages: LinhaMessage[];
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
}

/** O que as leituras da ingestão encontram em `conversations` / `organizations`. */
interface EstadoFalso {
  /** A conversa do teste. `null`/ausente = não existe linha para ela. */
  conversa?: {
    channel_session_id?: string | null;
    active_ai_agent_id?: string | null;
    metadata?: Record<string, unknown> | null;
    last_inbound_at?: string | null;
  } | null;
  /** `organizations.settings` da organização do teste. */
  settings?: unknown;
  /**
   * `channel_sessions.metadata` do canal do teste — onde mora a lista "Mensagens do
   * aparelho a ignorar". Ausente = canal sem a chave (o estado de toda instalação).
   */
  canalMetadata?: Record<string, unknown>;
}

/** Admin de mentira com um "banco" em memória só de `messages`. */
function bancoDeMentira(
  preexistentes: Array<Partial<LinhaMessage>> = [],
  estado: EstadoFalso = {},
): Duplo {
  const messages: LinhaMessage[] = preexistentes.map((m, i) => ({
    id: `pre-${i + 1}`,
    organization_id: "org-1",
    external_id: null,
    ...m,
  }));
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];

  const consulta = () => {
    let org: string | null = null;
    let externos: string[] = [];
    const filtrosExtras: Array<[string, unknown]> = [];
    // `.neq()` APLICADO, não decorativo: a re-checagem pós-insert da ingestão
    // (corrida com o envio, lib/waha/ingest.ts) exclui a própria linha recém-
    // inserida por `neq("id")`. Um elo que ignorasse o filtro acharia o eco nele
    // mesmo e mediria o caminho errado.
    const diferentes: Array<[string, unknown]> = [];
    const q = {
      neq(coluna: string, valor: unknown) {
        diferentes.push([coluna, valor]);
        return q;
      },
      eq(coluna: string, valor: string) {
        if (coluna === "organization_id") org = valor;
        else filtrosExtras.push([coluna, valor]);
        return q;
      },
      in(coluna: string, valores: string[]) {
        if (coluna === "external_id") externos = valores;
        else filtrosExtras.push([coluna, valores]);
        return q;
      },
      is(coluna: string, valor: unknown) {
        // `.is(col, null)` = `col IS NULL`. A checagem de eco do próprio envio
        // (`ehEcoDeEnvioNosso`, ver `lib/waha/ingest.ts`) pergunta por linhas
        // ainda SEM `external_id`; sem este elo o dublê estoura em
        // "is is not a function" e nove casos deste arquivo caem por um motivo
        // que nada tem a ver com o que eles medem.
        filtrosExtras.push([coluna, valor]);
        return q;
      },
      gte() {
        return q;
      },
      order() {
        return q;
      },
      then(ok: (v: unknown) => unknown) {
        // A checagem de eco lê uma LISTA (sem `.maybeSingle()`). Este arquivo
        // não mede o silêncio — quem mede é
        // `tests/unit/eco-do-envio-nao-silencia-o-bot.test.ts` —, então aqui
        // basta responder no formato certo.
        const casadas = messages.filter(
          (m) =>
            (org === null || m.organization_id === org) &&
            filtrosExtras.every(([c, v]) => (Array.isArray(v) ? v.includes(m[c]) : (m[c] ?? null) === v)) &&
            diferentes.every(([c, v]) => m[c] !== v),
        );
        return Promise.resolve(ok({ data: casadas, error: null }));
      },
      limit() {
        return q;
      },
      async maybeSingle() {
        const achou = messages.find(
          (m) =>
            m.organization_id === org &&
            m.external_id !== null &&
            externos.includes(m.external_id) &&
            diferentes.every(([c, v]) => m[c] !== v),
        );
        return { data: achou ? { id: achou.id } : null, error: null };
      },
    };
    return q;
  };

  // A conversa do teste. As leituras do roteamento (agente que aceita comando,
  // #5179) pedem colunas diferentes da MESMA linha, então o dublê devolve a
  // linha inteira — quem lê, escolhe.
  const conversa = estado.conversa
    ? { channel_session_id: null, active_ai_agent_id: null, ...estado.conversa }
    : null;
  const consultaDeConversa = () => {
    const q = {
      eq: () => q,
      in: () => q,
      is: () => q,
      limit: () => q,
      async maybeSingle() {
        return { data: conversa, error: null };
      },
      then(ok: (v: unknown) => unknown) {
        return Promise.resolve(ok({ data: conversa ? [conversa] : [], error: null }));
      },
    };
    return q;
  };

  // `organizations.settings` — a opção por organização do #5179.
  const consultaDeOrganizacao = () => {
    const linha = estado.settings === undefined ? null : { id: "org-1", settings: estado.settings };
    const q = {
      eq: () => q,
      async maybeSingle() {
        return { data: linha, error: null };
      },
      async single() {
        return { data: linha, error: null };
      },
      then(ok: (v: unknown) => unknown) {
        return Promise.resolve(ok({ data: linha, error: null }));
      },
    };
    return q;
  };

  // `channel_sessions.metadata` — a lista de mensagens do aparelho a ignorar.
  const consultaDeCanal = () => {
    const linha = { metadata: estado.canalMetadata ?? {} };
    const q = {
      eq: () => q,
      is: () => q,
      async maybeSingle() {
        return { data: linha, error: null };
      },
    };
    return q;
  };

  const tabela = (nome: string) => ({
    select: () =>
      nome === "conversations"
        ? consultaDeConversa()
        : nome === "organizations"
          ? consultaDeOrganizacao()
          : nome === "channel_sessions"
            ? consultaDeCanal()
            : consulta(),
    insert: (linha: Record<string, unknown>) => ({
      select: () => ({
        async maybeSingle() {
          if (nome !== "messages") return { data: { id: "x" }, error: null };
          const externo = linha.external_id as string | null;
          const colide =
            externo !== null &&
            messages.some((m) => m.organization_id === linha.organization_id && m.external_id === externo);
          if (colide) {
            return {
              data: null,
              error: { code: "23505", message: 'duplicate key value violates "messages_org_external_id_unique"' },
            };
          }
          const nova = { id: `msg-${messages.length + 1}`, ...linha } as LinhaMessage;
          messages.push(nova);
          return { data: { id: nova.id }, error: null };
        },
      }),
    }),
    // Encadeável em qualquer profundidade/ordem (.eq().in(), .eq().eq(), ...) — o
    // `pausarIaPorAtendimentoManual` (ver `lib/escalacao/atendimento-manual.ts`) faz `.update(...).eq("id",
    // ...).eq("organization_id", ...)`, dois `.eq()` seguidos, diferente do `.eq().in()`
    // que os demais updates deste arquivo já usavam. `await` num objeto plano (não-thenable)
    // simplesmente devolve o objeto — por isso resolver como `{ error: null }` direto
    // funciona em qualquer ponto da cadeia.
    update: () => {
      const encadeavel: { error: null; eq: () => typeof encadeavel; in: () => typeof encadeavel } = {
        error: null,
        eq: () => encadeavel,
        in: () => encadeavel,
      };
      return encadeavel;
    },
  });

  const admin = {
    from: (nome: string) => tabela(nome),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      // Sem os ids de retorno o ingest desiste antes do insert e o teste
      // passaria por não ter exercitado nada.
      if (fn === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
      return { data: null, error: null };
    },
  };

  return { admin, messages, rpcs };
}

const SESSION = { id: "sessao-1", organization_id: "org-1" };

function envelope(payload: WahaPayload): WahaEnvelope {
  return { event: "message.any", session: "default", payload };
}

/**
 * Payload REAL capturado numa instalação com o engine NOWEB (o padrão do kit),
 * quando o dono digita no celular. Note o que NÃO existe aqui: `to`.
 */
const CELULAR_NOWEB: WahaPayload = {
  id: "true_250302204792918@lid_2A1B890FB8AA87730CBC",
  from: "250302204792918@lid",
  fromMe: true,
  body: "respondi por aqui mesmo",
  timestamp: 1_760_000_000,
};

describe("mensagem digitada no celular do dono (fromMe)", () => {
  it("NOWEB sem `to`: a mensagem é gravada como outbound", async () => {
    const { admin, messages, rpcs } = bancoDeMentira();

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(messages, "a mensagem do celular sumiu — o webhook devolveu 200 e nada foi gravado").toHaveLength(1);
    // A forma CANÔNICA, não o id cru do payload: o eco grava o mesmo bare que o
    // envio grava, e é por isso que o `unique (organization_id, external_id)`
    // passa a valer como rede de segurança (issue #196). Ver
    // `tests/unit/dedup-external-id-waha.test.ts`.
    expect(messages[0]!.external_id).toBe("2A1B890FB8AA87730CBC");
    expect(messages[0]!.direction).toBe("outbound");
    expect(messages[0]!.body).toBe("respondi por aqui mesmo");
    expect(messages[0]!.sent_via).toBe("external_device");

    // O contato tem que ser o CHAT (o cliente), com a identidade @lid preservada.
    const contato = rpcs.find((c) => c.fn === "fn_upsert_wa_contact");
    expect(contato!.args.p_chat_id).toBe("250302204792918@lid");
    expect(contato!.args.p_lid).toBe("250302204792918");
  });

  it("controle: o MESMO payload COM `to` sempre gravou — a única variável é a ausência de `to`", async () => {
    // Isola a causa. Se este caso também falhasse, o defeito estaria em outro
    // lugar (guarda de conteúdo, filtro de grupo, dedup) e não em `p.to ?? ""`.
    const { admin, messages } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({ ...CELULAR_NOWEB, to: "250302204792918@lid" }),
      "req-1",
    );

    expect(messages).toHaveLength(1);
  });

  it("o descarte era silencioso porque chatId vazio caía na classificação de grupo", async () => {
    // COMO ERA, e por que o defeito não deixava rastro: `p.to ?? ""` produzia ""
    // e `parseChatId("")` não casava nenhum sufixo conhecido → devolvia `group`.
    // O `return` executado era o do filtro de grupo, uma linha ANTES da guarda
    // que a descrição do PR apontava. Grupo é descarte esperado, então ninguém
    // jamais pensaria em instrumentar ali — daí o silêncio total.
    //
    // COMO É AGORA: string vazia é `unknown`, não `group`. A ausência de dado
    // parou de se disfarçar de decisão de produto, e o descarte emite
    // `whatsapp.chat_id_not_recognized`. Ver ingest-chat-desconhecido.test.ts.
    expect(parseChatId("")).toEqual({ kind: "unknown", phone: null, lid: null });
  });

  it("pushName de mensagem fromMe é do OPERADOR — nunca vira nome do contato", async () => {
    // Sintoma real: dono manda msg do celular p/ cliente novo e o contato nasce
    // na lista como "connectsmartphones" (o nome de WhatsApp da LOJA). Em
    // payload fromMe, _data.pushName identifica o remetente — o operador — e
    // não o destinatário; e o coalesce do fn_upsert_wa_contact congela o nome
    // errado para sempre.
    const { admin, rpcs } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({ ...CELULAR_NOWEB, _data: { pushName: "connectsmartphones" } }),
      "req-1",
    );

    const contato = rpcs.find((c) => c.fn === "fn_upsert_wa_contact");
    expect(contato, "o contato do cliente nem foi criado").toBeDefined();
    expect(contato!.args.p_notify, "outbound batizou o cliente com o nome do operador").toBeNull();
  });
});

describe("single-contact phone echoes (#6231)", () => {
  const phone = {
    id: "true_5511900000001@c.us_3EB0ABC123",
    from: "5511900000001@c.us",
    fromMe: true,
    hasMedia: false,
  };
  const vcard = "BEGIN:VCARD\nVERSION:3.0\nFN:Test Contact\nTEL:+5511900000002\nEND:VCARD";

  it.each(["", undefined])("stores one contact on redelivery with body %j", async (body) => {
    const { admin, messages } = bancoDeMentira();
    const raw = envelope({ ...phone, body, _data: { message: { contactMessage: { vcard } } } });
    const routed = lerRoteamentoWaha(JSON.stringify(raw));
    const event = routed.ok ? conferirContratoWaha(routed.envelope) : routed;
    if (!event.ok) throw new Error(event.motivo);

    await dispatchWahaEvent(admin as never, SESSION as never, event.envelope, "first");
    await dispatchWahaEvent(admin as never, SESSION as never, event.envelope, "retry");

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      external_id: "3EB0ABC123",
      type: "contact",
      body: vcard,
      direction: "outbound",
      sent_via: "external_device",
    });
  });

  it.each([{ messageContextInfo: {} }, { contactMessage: {} }, { contactMessage: { vcard: {} } }])(
    "ignores an empty or unreadable payload %j",
    async (message) => {
      const { admin, messages, rpcs } = bancoDeMentira();
      const event = envelope({ ...phone, body: "", _data: { message } });

      await dispatchWahaEvent(admin as never, SESSION as never, event, "empty");

      expect(messages).toEqual([]);
      expect(rpcs).toEqual([]);
    },
  );
});

describe("controles — o que tem que continuar sendo descartado", () => {
  it("grupo continua fora do CRM mesmo quando o chat vem do id", async () => {
    const { admin, messages } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({
        id: "true_120363000000000000@g.us_2A1B890FB8AA87730CBC",
        from: "120363000000000000@g.us",
        fromMe: true,
        body: "mensagem no grupo",
      }),
      "req-1",
    );

    expect(messages, "grupo não faz binding CRM").toHaveLength(0);
  });

  it("id de 4 segmentos (grupo, formato documentado do WAHA) não cria contato", async () => {
    // A doc do WAHA declara `{fromMe}_{chatId}_{messageId}[_{participant}]` — o
    // 4º segmento existe em GRUPO. Com ele, `chatIdFromWaMessageId` devolve
    // "…@g.us_4CC5…": lixo NÃO-nulo, que por ser não-nulo atropela o `?? p.from`.
    //
    // Hoje o desfecho ainda é o certo, mas por ACIDENTE: `parseChatId` joga
    // qualquer sufixo desconhecido no balde `group`, e grupo é descartado. A
    // segurança mora em ingest.ts, não no parser — então quem mexer no
    // `parseChatId` quebra isto aqui, e é para isso que este caso existe.
    const { admin, messages, rpcs } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({
        id: "true_11111111111@g.us_4CC5EDD64BC22EBA6D639F2AF571346C_9999@lid",
        from: "11111111111@g.us",
        fromMe: true,
        body: "mensagem de grupo com participant no id",
      }),
      "req-1",
    );

    expect(messages).toHaveLength(0);
    expect(rpcs.some((c) => c.fn === "fn_upsert_wa_contact"), "criou contato a partir do id de grupo").toBe(false);
  });

  it("evento sem corpo e sem mídia continua descartado", async () => {
    // WAHA emite eventos vazios para status/read-receipt/presence.
    const { admin, messages } = bancoDeMentira();

    await dispatchWahaEvent(admin as never, SESSION as never, envelope({ ...CELULAR_NOWEB, body: undefined }), "req-1");

    expect(messages).toHaveLength(0);
  });

  it("id sem chat embutido e sem `to` não inventa contato a partir de lixo", async () => {
    const { admin, messages, rpcs } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({ id: "true_naoehchat_2A1B890", fromMe: true, body: "oi" }),
      "req-1",
    );

    expect(messages).toHaveLength(0);
    expect(rpcs.some((c) => c.fn === "fn_upsert_wa_contact")).toBe(false);
  });
});

describe("eco do próprio envio", () => {
  it("linha já gravada com o id bare não vira segunda mensagem", async () => {
    // O envio (composer/IA) grava `external_id` = id bare devolvido pelo WAHA
    // NOWEB (`2A1B…`); o mesmo envio volta pelo webhook com o id COMPOSTO
    // (`true_<chat>_2A1B…`). Aqui quem segura é a LEITURA: o SELECT cobre as
    // duas formas e este caso é o em que o envio já commitou antes do eco
    // chegar. O caso em que ele NÃO commitou a tempo é o da catraca
    // `tests/unit/dedup-external-id-waha.test.ts` — é ali que só o INSERT
    // gravando a forma canônica fecha a janela (#196).
    const { admin, messages } = bancoDeMentira([
      { organization_id: "org-1", external_id: "2A1B890FB8AA87730CBC", direction: "outbound", body: "respondi por aqui mesmo" },
    ]);

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(messages, "a mesma frase apareceu duas vezes na conversa").toHaveLength(1);
    expect(messages[0]!.external_id).toBe("2A1B890FB8AA87730CBC");
  });

  it("controle: mensagem DIFERENTE no mesmo chat continua entrando", async () => {
    // Sem este controle, um dedup largo demais (que casasse por chat, por
    // exemplo) passaria nas asserções acima engolindo mensagens legítimas.
    const { admin, messages } = bancoDeMentira([
      { organization_id: "org-1", external_id: "OUTRAMENSAGEM111", direction: "outbound" },
    ]);

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(messages).toHaveLength(2);
  });

  it("JANELA CONHECIDA: enquanto o envio está `queued` sem external_id, o eco duplica", async () => {
    // ⚠️ Documenta um defeito conhecido, não o aprova. Se alguém fechar a
    // janela, este caso fica vermelho — e é para ficar: o número certo passa a
    // ser 1, e quem consertar atualiza aqui.
    //
    // O envio (app/api/v1/messages/_handler.ts) grava a linha ANTES de falar com
    // o canal (status `queued`, `external_id` NULL) e só carimba o external_id
    // num UPDATE depois que o adapter responde. O eco que chegar nesse intervalo
    // não encontra nada para casar — nem por id completo, nem por bare.
    //
    // Antes do PR isso não aparecia no NOWEB porque o eco era descartado junto
    // com as mensagens legítimas do celular. É o preço de consertar aquilo: no
    // engine padrão do kit, esta duplicação em corrida é comportamento NOVO.
    const { admin, messages } = bancoDeMentira([
      { organization_id: "org-1", external_id: null, direction: "outbound", body: "respondi por aqui mesmo" },
    ]);

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(messages, "se virou 1, a janela foi fechada — atualize este caso").toHaveLength(2);
  });

  it("o dedup é por organização — o eco de outro tenant não bloqueia o meu", async () => {
    // Service role bypassa RLS: sem o filtro explícito de organization_id, uma
    // linha de OUTRO tenant com o mesmo id faria a mensagem desta org sumir.
    const { admin, messages } = bancoDeMentira([
      { organization_id: "org-2", external_id: "2A1B890FB8AA87730CBC", direction: "outbound" },
    ]);

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(messages, "vazamento entre tenants: o dedup olhou fora da organização").toHaveLength(2);
  });
});

describe("precedência dos três candidatos a chat", () => {
  // `from` = OPERADOR é o cenário WEBJS (no NOWEB, `from` é o próprio chat).
  const WEBJS: WahaPayload = {
    id: "true_5511999999999@c.us_3EB0ABCDEF",
    from: "5599888888888@c.us",
    to: "5511999999999@c.us",
    fromMe: true,
    body: "resposta pelo WhatsApp Web",
  };

  it("`to` vence: com ele presente, o contato é o destinatário", async () => {
    const { admin, rpcs } = bancoDeMentira();
    await dispatchWahaEvent(admin as never, SESSION as never, envelope(WEBJS), "req-1");
    expect(rpcs.find((c) => c.fn === "fn_upsert_wa_contact")!.args.p_chat_id).toBe("5511999999999@c.us");
  });

  it("sem `to`, o id composto vence `from` — mesmo com `from` sendo outro número", async () => {
    // Guarda de vacuidade: o `from` aqui é DIFERENTE do chat do id, senão o caso
    // passaria mesmo que a precedência estivesse invertida.
    const { admin, rpcs } = bancoDeMentira();
    await dispatchWahaEvent(admin as never, SESSION as never, envelope({ ...WEBJS, to: undefined }), "req-1");
    const chat = rpcs.find((c) => c.fn === "fn_upsert_wa_contact")!.args.p_chat_id;
    expect(chat).toBe("5511999999999@c.us");
    expect(chat).not.toBe("5599888888888@c.us");
  });

  it("sem `to` E com id sem chat embutido, `from` VIRA o contato — inclusive no WEBJS", async () => {
    // ⚠️ Este caso documenta um comportamento, não o aprova.
    //
    // No NOWEB está certo: `from` de uma mensagem fromMe É o chat. No WEBJS
    // seria errado — `from` é o número do operador, e o CRM criaria um contato
    // com o próprio número da empresa.
    //
    // O ingest NÃO sabe qual engine falou com ele. O que impede o dano hoje é o
    // WAHA nunca produzir a combinação (sem `to` + id bare) no WEBJS — garantia
    // EXTERNA, não uma proteção do nosso código. Se algum dia produzir, o
    // sintoma é contato fantasma com o número da empresa. Escrito aqui para que
    // isso seja uma decisão consciente e não uma surpresa.
    const { admin, rpcs } = bancoDeMentira();
    await dispatchWahaEvent(
      admin as never,
      SESSION as never,
      envelope({ id: "3EB0ABCDEF", from: "5599888888888@c.us", fromMe: true, body: "oi" }),
      "req-1",
    );
    expect(rpcs.find((c) => c.fn === "fn_upsert_wa_contact")!.args.p_chat_id).toBe("5599888888888@c.us");
  });
});

/**
 * #5179 — A FALA DO VENDEDOR PELO CELULAR NÃO PAUSA A IA ANTES DA RESPOSTA.
 *
 * A opção é da ORGANIZAÇÃO (`settings.prospeccao`) e vem DESLIGADA. Quando
 * ligada, a pausa é dispensada só quando as três condições valem juntas:
 * conversa de PROSPECÇÃO (`metadata.prospecting_campaign_id`), lead que AINDA
 * NÃO respondeu (`last_inbound_at` nulo) e a opção ligada. Os quatro casos
 * abaixo são exatamente essa matriz — e os três em que a pausa acontece provam
 * que a opção não afrouxou nada fora da janela pedida.
 *
 * ⚠️ MEDIDO PELO `audit`: o motivo da dispensa (`pausa_pulada`) é a única
 * testemunha de que a IA seguiu ligada de propósito, e não por acidente.
 */
describe("#5179 — pausa da IA na prospecção antes da primeira resposta", () => {
  const MOTIVO = "prospeccao_sem_resposta_do_lead";
  const CONVERSA_DE_CAMPANHA = { metadata: { prospecting_campaign_id: "campanha-1" } };
  const LIGADO = { prospeccao: { nao_pausar_antes_da_primeira_resposta: true } };

  beforeEach(() => {
    pausa.mockClear();
    vi.mocked(audit).mockClear();
  });

  /** O metadata do `message.sent` desta ingestão (o audit que leva o motivo). */
  async function eventoSentido(): Promise<Record<string, unknown>> {
    const chamada = vi
      .mocked(audit)
      .mock.calls.find(([evento]) => (evento as { action?: string }).action === "message.sent");
    expect(chamada, "a ingestão não registrou o message.sent").toBeDefined();
    return (chamada![0] as { metadata?: Record<string, unknown> }).metadata ?? {};
  }

  it("(a) opção DESLIGADA: a pausa acontece como hoje", async () => {
    const { admin } = bancoDeMentira([], {
      conversa: CONVERSA_DE_CAMPANHA,
      settings: { prospeccao: { nao_pausar_antes_da_primeira_resposta: false } },
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(pausa, "opção desligada não pode mudar a pausa").toHaveBeenCalledTimes(1);
    expect(await eventoSentido()).not.toHaveProperty("pausa_pulada");
  });

  it("(a2) opção AUSENTE é o padrão desligado: a pausa acontece", async () => {
    // O padrão não é um detalhe: quem nunca abriu a tela não pode herdar a
    // opção nova. `settings` sem a fatia é o estado de toda instalação de hoje.
    const { admin } = bancoDeMentira([], { conversa: CONVERSA_DE_CAMPANHA, settings: {} });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(pausa).toHaveBeenCalledTimes(1);
    expect(await eventoSentido()).not.toHaveProperty("pausa_pulada");
  });

  it("(b) ligada + conversa de campanha + lead sem resposta: a pausa NÃO acontece", async () => {
    const { admin } = bancoDeMentira([], {
      conversa: { ...CONVERSA_DE_CAMPANHA, last_inbound_at: null },
      settings: LIGADO,
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(pausa, "a IA foi calada antes de o lead responder").not.toHaveBeenCalled();
    expect(await eventoSentido()).toMatchObject({ pausa_pulada: MOTIVO });
  });

  it("(c) ligada + campanha, mas o lead JÁ respondeu: a pausa acontece", async () => {
    // Depois da primeira resposta, quem fala pelo celular é atendimento: a IA
    // não pode responder por cima. O limite da opção é este caso.
    const { admin } = bancoDeMentira([], {
      conversa: { ...CONVERSA_DE_CAMPANHA, last_inbound_at: "2026-11-23T22:00:00.000Z" },
      settings: LIGADO,
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(pausa).toHaveBeenCalledTimes(1);
    expect(await eventoSentido()).not.toHaveProperty("pausa_pulada");
  });

  it("(d) ligada + conversa que NÃO é de campanha: a pausa acontece", async () => {
    // A sabotagem que prova este caso é remover a condição de campanha (ver o
    // PR): atendimento comum não pode herdar a dispensa da prospecção.
    const { admin } = bancoDeMentira([], {
      conversa: { metadata: {}, last_inbound_at: null },
      settings: LIGADO,
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(CELULAR_NOWEB), "req-1");

    expect(pausa, "conversa de atendimento comum foi tratada como prospecção").toHaveBeenCalledTimes(1);
    expect(await eventoSentido()).not.toHaveProperty("pausa_pulada");
  });
});

describe("mensagens do aparelho a ignorar — o aviso do sistema antigo no mesmo número", () => {
  // O texto REAL do cliente (AMS Home Planejados): muitos espaços e linhas em branco.
  const AVISO =
    "Olá,  \n\n\nMuito prazer ter você aqui!\n\n  Acabamos de receber seu contato e em breve um de nossos\ncolaboradores iniciará seu atendimento.\n\nObrigado";
  const LISTA = {
    mensagens_do_aparelho_ignoradas: [{ texto: "Acabamos de receber seu contato", modo: "contem" }],
  };
  const comTexto = (body: string, id = "true_250302204792918@lid_AVISO0000000000000001"): WahaPayload => ({
    ...CELULAR_NOWEB,
    id,
    body,
  });

  beforeEach(() => {
    pausa.mockClear();
    vi.mocked(audit).mockClear();
  });

  async function eventoSentido(): Promise<Record<string, unknown>> {
    const chamada = vi
      .mocked(audit)
      .mock.calls.find(([evento]) => (evento as { action?: string }).action === "message.sent");
    expect(chamada, "a ingestão não registrou o message.sent").toBeDefined();
    return (chamada![0] as { metadata?: Record<string, unknown> }).metadata ?? {};
  }

  it("o aviso que casa com a lista: NÃO pausa a IA, grava como `automation` e fica no histórico", async () => {
    const { admin, messages } = bancoDeMentira([], { canalMetadata: LISTA });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(pausa, "o aviso do sistema antigo calou a IA").not.toHaveBeenCalled();
    expect(messages, "o aviso sumiu do histórico").toHaveLength(1);
    expect(messages[0]!.sent_via).toBe("automation");
    expect(messages[0]!.direction).toBe("outbound");
    expect(messages[0]!.body).toBe(AVISO);
    expect(await eventoSentido()).toMatchObject({ pausa_pulada: "mensagem_do_aparelho_ignorada" });
  });

  it("o aviso ignorado NÃO carimba a conversa como respondida (fila, não lidas, last_outbound_at)", async () => {
    const { admin, rpcs } = bancoDeMentira([], { canalMetadata: LISTA });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(
      rpcs.filter((c) => c.fn === "fn_mark_conversation_message"),
      "o carimbo de saída tirou o cliente da fila e fez a carência ler 'já houve 1º contato'",
    ).toHaveLength(0);
  });

  it("controle: a fala de atendente que NÃO casa continua silenciando a IA, como hoje", async () => {
    const { admin, messages, rpcs } = bancoDeMentira([], { canalMetadata: LISTA });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto("Oi, já te passo o orçamento")), "req-1");

    expect(pausa, "a lista vazou: fala humana comum deixou de pausar a IA").toHaveBeenCalledTimes(1);
    expect(messages[0]!.sent_via).toBe("external_device");
    expect(rpcs.filter((c) => c.fn === "fn_mark_conversation_message")).toHaveLength(1);
    expect(await eventoSentido()).not.toHaveProperty("pausa_pulada");
  });

  it("sem nenhuma entrada na lista (o padrão de todo canal), o comportamento atual é mantido", async () => {
    const { admin, messages } = bancoDeMentira([], { canalMetadata: {} });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(pausa).toHaveBeenCalledTimes(1);
    expect(messages[0]!.sent_via).toBe("external_device");
  });

  it("entrada `regex` gravada antes não ignora nada: só `contem` existe, e a fala pausa a IA como sempre", async () => {
    const { admin, messages } = bancoDeMentira([], {
      canalMetadata: { mensagens_do_aparelho_ignoradas: [{ texto: "receber seu contato.*colaboradores", modo: "regex" }] },
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(pausa).toHaveBeenCalledTimes(1);
    expect(messages[0]!.sent_via).toBe("external_device");
  });

  it("o comando `#off` não é lido como comando quando a mensagem é ignorada", async () => {
    // Um aviso de outro sistema não controla a IA. A lista vence antes de o
    // roteamento olhar o texto como comando.
    const { admin } = bancoDeMentira([], {
      canalMetadata: { mensagens_do_aparelho_ignoradas: [{ texto: "#off", modo: "contem" }] },
    });

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto("#off")), "req-1");

    expect(pausa).not.toHaveBeenCalled();
    expect(await eventoSentido()).not.toHaveProperty("control_command");
  });

  it("o eco de um envio NOSSO nunca é tratado como aviso ignorado", async () => {
    // Já gravada pelo envio (id bare no banco): é eco, sai por dedup antes de qualquer
    // decisão — nada é gravado de novo e a lista não é consultada para ele.
    const { admin, messages } = bancoDeMentira(
      [{ external_id: "AVISO0000000000000001", direction: "outbound", sent_via: "ai", body: AVISO }],
      { canalMetadata: LISTA },
    );

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(messages).toHaveLength(1);
    expect(messages[0]!.sent_via).toBe("ai");
  });

  it("eco de envio NOSSO em voo, mesmo com o texto da lista, segue o caminho de eco (não vira 'ignorada')", async () => {
    // O CRM mandou esta frase agora (linha `queued` sem id) e o webhook devolve o eco
    // antes de o id ser gravado. É envio nosso: não pausa (é eco) e NÃO vira `automation`
    // por causa da lista — a decisão de eco vem antes e vale como sempre valeu.
    const { admin, messages } = bancoDeMentira(
      [
        {
          external_id: null,
          conversation_id: "conversa-1",
          direction: "outbound",
          sent_via: "ai",
          status: "queued",
          body: AVISO,
        },
      ],
      { canalMetadata: LISTA },
    );

    await dispatchWahaEvent(admin as never, SESSION as never, envelope(comTexto(AVISO)), "req-1");

    expect(pausa, "eco de envio nosso pausou a IA").not.toHaveBeenCalled();
    const gravadaDoEco = messages.find((m) => m.external_id?.endsWith("AVISO0000000000000001"));
    expect(gravadaDoEco?.sent_via, "o eco foi reclassificado pela lista").toBe("external_device");
  });
});
