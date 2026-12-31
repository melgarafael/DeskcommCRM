import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { conferirContratoWaha, lerRoteamentoWaha, lerRoteamentoWahaPorToken } from "@/lib/waha/envelope";
import { dispatchWahaEvent, type WahaEnvelope } from "@/lib/waha/ingest";

interface Linha {
  id: string;
  organization_id: string;
  channel_session_id: string;
  external_id: string | null;
  status: string;
  ack?: number | null;
  delivered_at?: string | null;
  read_at?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  updated_at?: string | null;
  conversation_id?: string | null;
  contact_id?: string | null;
  sent_via?: string | null;
  [coluna: string]: unknown;
}

interface Emitido {
  p_event_type: string;
  p_organization_id: string;
  p_payload: { message_id: string; erro: { codigo: string } };
}

const ORG_A = "org-a";
const ORG_B = "org-b";
const SESSAO_1 = { id: "sessao-1", organization_id: ORG_A, is_warmup_complete: true, warmup_started_at: null };
const SESSAO_2 = { id: "sessao-2", organization_id: ORG_A, is_warmup_complete: true, warmup_started_at: null };
const GRUPO = "120363000000000001@g.us";
const MSG_ID = "3EB0A1B2C3D4E5F67890";
const CANONICO_GRUPO = `true_${GRUPO}_${MSG_ID}`;
const ID_QUATRO_PARTES = `true_${GRUPO}_${MSG_ID}_5511999998888@c.us`;
const ME = { id: "5511999998888@c.us", lid: "7711223344@lid", pushName: "Loja" };
const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-20T10:01:00.000Z";

function banco(linhas: Linha[]) {
  const emitidos: Emitido[] = [];

  class Consulta {
    private readonly filtros: Array<(l: Linha) => boolean> = [];
    private valores: Record<string, unknown> | null = null;

    update(valores: Record<string, unknown>) {
      this.valores = valores;
      return this;
    }
    select(_colunas?: string) {
      return this;
    }
    eq(coluna: string, valor: unknown) {
      this.filtros.push((l) => l[coluna] === valor);
      return this;
    }
    in(coluna: string, valores: unknown[]) {
      this.filtros.push((l) => valores.includes(l[coluna]));
      return this;
    }
    neq(coluna: string, valor: unknown) {
      this.filtros.push((l) => l[coluna] !== valor);
      return this;
    }
    is(coluna: string, valor: null) {
      this.filtros.push((l) => (valor === null ? l[coluna] == null : l[coluna] === valor));
      return this;
    }
    then(ok?: (r: unknown) => unknown, falha?: (e: unknown) => unknown): Promise<unknown> {
      const alvo = linhas.filter((l) => this.filtros.every((f) => f(l)));
      if (this.valores) for (const l of alvo) Object.assign(l, this.valores);
      const resultado = { data: alvo.map((l) => ({ ...l })), error: null };
      return Promise.resolve(resultado).then(ok, falha);
    }
  }

  const admin = {
    from: (tabela: string) => {
      if (tabela !== "messages") throw new Error(`tabela inesperada no dublê: ${tabela}`);
      return new Consulta();
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "emit_event") emitidos.push(args as unknown as Emitido);
      return { data: null, error: null };
    },
  };
  return { admin, emitidos };
}

function linha(extra: Partial<Linha> = {}): Linha {
  return {
    id: "m1",
    organization_id: ORG_A,
    channel_session_id: SESSAO_1.id,
    external_id: CANONICO_GRUPO,
    status: "sent",
    ack: 0,
    delivered_at: null,
    read_at: null,
    error_code: null,
    sent_via: "user",
    ...extra,
  };
}

describe("recibo de grupo via message.ack.group e message.ack", () => {
  it("NOWEB 2026.11.1: primeiro participante recebe (receiptTimestamp + ack 1) marca entregue e leitura marca lida", async () => {
    const filas = [linha()];
    const { admin } = banco(filas);

    const entregaNoweb = {
      event: "message.ack.group",
      session: "default",
      payload: {
        id: ID_QUATRO_PARTES,
        from: GRUPO,
        to: GRUPO,
        participant: "5511988887777@c.us",
        fromMe: true,
        ack: 1,
        ackName: "SERVER",
        _data: {
          key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
          receipt: { userJid: "5511988887777@s.whatsapp.net", receiptTimestamp: 1767000000 },
        },
      },
    } as WahaEnvelope;

    await dispatchWahaEvent(admin as never, SESSAO_1 as never, entregaNoweb, "req-g1");
    expect(filas[0]).toMatchObject({ status: "delivered", ack: 2, read_at: null });
    expect(typeof filas[0]?.delivered_at).toBe("string");
    const entregueEm = filas[0]?.delivered_at;

    const leituraNoweb = {
      event: "message.ack.group",
      session: "default",
      payload: {
        id: ID_QUATRO_PARTES,
        from: GRUPO,
        to: GRUPO,
        participant: "5511977776666@c.us",
        fromMe: true,
        ack: 3,
        ackName: "READ",
        _data: {
          key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
          receipt: { userJid: "5511977776666@s.whatsapp.net", readTimestamp: 1767000020 },
        },
      },
    } as WahaEnvelope;

    await dispatchWahaEvent(admin as never, SESSAO_1 as never, leituraNoweb, "req-g2");
    expect(filas[0]).toMatchObject({ status: "read", ack: 3, delivered_at: entregueEm });
    expect(typeof filas[0]?.read_at).toBe("string");
  });

  it("NOWEB 2026.11.1: receipt com receiptTimestamp e readTimestamp juntos avança para lida", async () => {
    const filas = [linha({ sent_via: "ai" })];
    const { admin } = banco(filas);

    const evento = {
      event: "message.ack.group",
      session: "default",
      payload: {
        id: ID_QUATRO_PARTES,
        from: GRUPO,
        fromMe: true,
        ack: 1,
        ackName: "SERVER",
        _data: {
          key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
          receipt: {
            userJid: "5511977776666@s.whatsapp.net",
            receiptTimestamp: 1767000000,
            readTimestamp: 1767000020,
          },
        },
      },
    } as WahaEnvelope;

    await dispatchWahaEvent(admin as never, SESSAO_1 as never, evento, "req-g-both");
    expect(filas[0]).toMatchObject({ status: "read", ack: 3 });
    expect(filas[0]?.delivered_at).toBe(filas[0]?.read_at);
  });

  it("message.ack.group com ack 2 e ack 4 sem _data.receipt funciona para mensagem da IA e do CRM", async () => {
    const filas = [
      linha({ id: "m-ia", sent_via: "ai", external_id: CANONICO_GRUPO }),
      linha({ id: "m-legado", sent_via: "user", external_id: MSG_ID }),
    ];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: { id: ID_QUATRO_PARTES, from: GRUPO, participant: "9999@lid", fromMe: true, ack: 2, ackName: "DEVICE" },
      } as WahaEnvelope,
      "req-g3",
    );
    expect(filas[0]).toMatchObject({ status: "delivered", ack: 2 });
    expect(filas[1]).toMatchObject({ status: "delivered", ack: 2 });

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: { id: ID_QUATRO_PARTES, from: GRUPO, participant: "8888@lid", fromMe: true, ack: 4, ackName: "PLAYED" },
      } as WahaEnvelope,
      "req-g4",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 4 });
    expect(filas[1]).toMatchObject({ status: "read", ack: 4 });
  });

  it("event message.ack com id de grupo de 4 segmentos (exemplo da doc) também atualiza o recibo", async () => {
    const filas = [linha()];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack",
        session: "default",
        payload: {
          id: `true_${GRUPO}_${MSG_ID}_9999@lid`,
          from: GRUPO,
          participant: "9999@lid",
          fromMe: true,
          ack: 3,
          ackName: "READ",
        },
      } as WahaEnvelope,
      "req-g-doc",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 3 });
    expect(typeof filas[0]?.delivered_at).toBe("string");
    expect(typeof filas[0]?.read_at).toBe("string");
  });

  it("ack nunca volta para trás quando outro participante recebe depois de já lida", async () => {
    const filas = [linha({ status: "read", ack: 3, delivered_at: T1, read_at: T2 })];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          participant: "7777@lid",
          fromMe: true,
          ack: 2,
          ackName: "DEVICE",
        },
      } as WahaEnvelope,
      "req-g-back",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 3, delivered_at: T1, read_at: T2 });
  });

  it("erro de um participante (ack -1) em grupo não marca a mensagem inteira como falha", async () => {
    const filas = [linha({ status: "sent", ack: 1, conversation_id: "c1", contact_id: "k1" })];
    const { admin, emitidos } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          participant: "5511966665555@c.us",
          fromMe: true,
          ack: -1,
          ackName: "ERROR",
        },
      } as WahaEnvelope,
      "req-g-err-1",
    );
    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack",
        session: "default",
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          participant: "5511966665555@c.us",
          fromMe: true,
          ack: -1,
          ackName: "ERROR",
        },
      } as WahaEnvelope,
      "req-g-err-2",
    );

    expect(filas[0]).toMatchObject({ status: "sent", ack: 1, error_code: null });
    expect(emitidos).toHaveLength(0);
  });

  it("ack -1 de grupo com id de 3 partes, sem participante, é erro do envio inteiro e marca falha (como na main)", async () => {
    const filas = [
      linha({ id: "g-err-s1", status: "sent", ack: 1, conversation_id: "c1", contact_id: "k1" }),
      linha({ id: "g-err-s2", channel_session_id: SESSAO_2.id, status: "sent", ack: 1 }),
      linha({ id: "g-err-org-b", organization_id: ORG_B, status: "sent", ack: 1 }),
    ];
    const { admin, emitidos } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack",
        session: "default",
        payload: { id: CANONICO_GRUPO, from: GRUPO, fromMe: true, ack: -1, ackName: "ERROR" },
      } as WahaEnvelope,
      "req-g-err-3p",
    );

    expect(filas.find((f) => f.id === "g-err-s1")).toMatchObject({ status: "failed", ack: -1, error_code: "ack_error" });
    expect(filas.find((f) => f.id === "g-err-s2")).toMatchObject({ status: "sent", ack: 1, error_code: null });
    expect(filas.find((f) => f.id === "g-err-org-b")).toMatchObject({ status: "sent", ack: 1, error_code: null });
    expect(emitidos.map((e) => e.p_payload.message_id)).toEqual(["g-err-s1"]);
  });

  it("ack -1 de grupo com participante (4.º segmento do id ou campo participant) é ignorado", async () => {
    const filas = [linha({ status: "sent", ack: 1, conversation_id: "c1", contact_id: "k1" })];
    const { admin, emitidos } = banco(filas);

    for (const payload of [
      { id: ID_QUATRO_PARTES, from: GRUPO, fromMe: true, ack: -1, ackName: "ERROR" },
      { id: CANONICO_GRUPO, from: GRUPO, participant: "5511966665555@c.us", fromMe: true, ack: -1, ackName: "ERROR" },
    ]) {
      await dispatchWahaEvent(
        admin as never,
        SESSAO_1 as never,
        { event: "message.ack", session: "default", payload } as WahaEnvelope,
        "req-g-err-part",
      );
    }

    expect(filas[0]).toMatchObject({ status: "sent", ack: 1, error_code: null });
    expect(emitidos).toHaveLength(0);
  });

  it("filtra organização e sessão do canal: dois números da mesma org no mesmo grupo não se cruzam", async () => {
    const filas = [
      linha({ id: "org-a-s1", organization_id: ORG_A, channel_session_id: SESSAO_1.id }),
      linha({ id: "org-a-s2", organization_id: ORG_A, channel_session_id: SESSAO_2.id }),
      linha({ id: "org-b-s1", organization_id: ORG_B, channel_session_id: SESSAO_1.id }),
    ];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          participant: "5511988887777@c.us",
          fromMe: true,
          ack: 2,
          ackName: "DEVICE",
        },
      } as WahaEnvelope,
      "req-g-iso",
    );

    expect(filas.find((f) => f.id === "org-a-s1")).toMatchObject({ status: "delivered", ack: 2 });
    expect(filas.find((f) => f.id === "org-a-s2")).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });
    expect(filas.find((f) => f.id === "org-b-s1")).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          participant: "5511988887777@c.us",
          fromMe: true,
          ack: 3,
          ackName: "READ",
        },
      } as WahaEnvelope,
      "req-g-iso-read",
    );

    expect(filas.find((f) => f.id === "org-a-s1")).toMatchObject({ status: "read", ack: 3 });
    expect(typeof filas.find((f) => f.id === "org-a-s1")?.read_at).toBe("string");
    expect(filas.find((f) => f.id === "org-a-s2")).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });
    expect(filas.find((f) => f.id === "org-b-s1")).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });
  });

  it("id desconhecido ou malformado em grupo é ignorado sem erro", async () => {
    const filas = [linha({ external_id: CANONICO_GRUPO })];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: `true_${GRUPO}_OUTRA99999999_5511988887777@c.us`,
          from: GRUPO,
          fromMe: true,
          ack: 3,
        },
      } as WahaEnvelope,
      "req-g-miss",
    );
    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: {
          id: `true_${GRUPO}_5511988887777@c.us`,
          from: GRUPO,
          fromMe: true,
          ack: 3,
        },
      } as WahaEnvelope,
      "req-g-bad",
    );

    expect(filas[0]).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });
  });

  it("contrato do webhook aceita payload real de message.ack.group do NOWEB 2026.11.1", () => {
    const raw = JSON.stringify({
      event: "message.ack.group",
      session: "default",
      payload: {
        id: ID_QUATRO_PARTES,
        from: GRUPO,
        to: GRUPO,
        participant: "5511988887777@c.us",
        fromMe: true,
        ack: 1,
        ackName: "SERVER",
        _data: {
          key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
          receipt: { userJid: "5511988887777@s.whatsapp.net", receiptTimestamp: 1767000000 },
        },
      },
    });
    const rGlobal = lerRoteamentoWaha(raw);
    expect(rGlobal.ok).toBe(true);
    if (rGlobal.ok) expect(conferirContratoWaha(rGlobal.envelope).ok).toBe(true);

    const rToken = lerRoteamentoWahaPorToken(raw);
    expect(rToken.ok).toBe(true);
    if (rToken.ok) expect(conferirContratoWaha(rToken.envelope).ok).toBe(true);
  });

  it("casa também external_id de 4 segmentos e ignora status@broadcast", async () => {
    const filas = [linha({ id: "m-4p", external_id: ID_QUATRO_PARTES })];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: { id: "true_status@broadcast_3EB0STATUS_5511@c.us", from: "status@broadcast", ack: 3 },
      } as WahaEnvelope,
      "req-status-bc",
    );
    expect(filas[0]).toMatchObject({ status: "sent", ack: 0 });

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        payload: { id: ID_QUATRO_PARTES, from: GRUPO, fromMe: true, ack: 3, ackName: "READ" },
      } as WahaEnvelope,
      "req-4p",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 3 });
  });

  it("conversa individual não filtra por sessão e continua marcando entregue, lida e falha como antes", async () => {
    const filas = [
      linha({ id: "dm-outra-sessao", organization_id: ORG_A, channel_session_id: SESSAO_2.id, external_id: MSG_ID, status: "sent", ack: 0 }),
      linha({ id: "dm-outra-org", organization_id: ORG_B, channel_session_id: SESSAO_1.id, external_id: MSG_ID, status: "sent", ack: 0 }),
    ];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack",
        session: "default",
        payload: { id: `true_5511999998888@c.us_${MSG_ID}`, from: "5511999998888@c.us", fromMe: true, ack: 3 },
      } as WahaEnvelope,
      "req-dm-ok",
    );

    expect(filas.find((f) => f.id === "dm-outra-sessao")).toMatchObject({ status: "read", ack: 3 });
    expect(typeof filas.find((f) => f.id === "dm-outra-sessao")?.delivered_at).toBe("string");
    expect(typeof filas.find((f) => f.id === "dm-outra-sessao")?.read_at).toBe("string");
    expect(filas.find((f) => f.id === "dm-outra-org")).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });

    const filasErro = [
      linha({ id: "dm-err-s2", organization_id: ORG_A, channel_session_id: SESSAO_2.id, external_id: MSG_ID, status: "sent", ack: 1 }),
      linha({ id: "dm-err-org-b", organization_id: ORG_B, channel_session_id: SESSAO_1.id, external_id: MSG_ID, status: "sent", ack: 1 }),
    ];
    const bErro = banco(filasErro);

    await dispatchWahaEvent(
      bErro.admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack",
        session: "default",
        payload: { id: `true_5511999998888@c.us_${MSG_ID}`, from: "5511999998888@c.us", fromMe: true, ack: -1 },
      } as WahaEnvelope,
      "req-dm-err",
    );

    expect(filasErro.find((f) => f.id === "dm-err-s2")).toMatchObject({ status: "failed", ack: -1, error_code: "ack_error" });
    expect(filasErro.find((f) => f.id === "dm-err-org-b")).toMatchObject({ status: "sent", ack: 1, error_code: null });
    expect(bErro.emitidos.map((e) => e.p_payload.message_id)).toEqual(["dm-err-s2"]);
  });

  it("eco do celular com 4º segmento @lid recebe entrega e leitura quando o recibo chega com @c.us", async () => {
    const filas = [linha({ id: "m-lid", external_id: `true_${GRUPO}_${MSG_ID}_${ME.lid}`, sent_via: "external_device" })];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        me: ME,
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          to: GRUPO,
          participant: "5511988887777@c.us",
          fromMe: true,
          ack: 1,
          ackName: "SERVER",
          _data: {
            key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
            receipt: { userJid: "5511988887777@s.whatsapp.net", receiptTimestamp: 1767000000 },
          },
        },
      } as WahaEnvelope,
      "req-lid-deliv",
    );
    expect(filas[0]).toMatchObject({ status: "delivered", ack: 2, read_at: null });
    expect(typeof filas[0]?.delivered_at).toBe("string");
    const entregueEm = filas[0]?.delivered_at;

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        me: ME,
        payload: {
          id: ID_QUATRO_PARTES,
          from: GRUPO,
          to: GRUPO,
          participant: "5511977776666@c.us",
          fromMe: true,
          ack: 3,
          ackName: "READ",
          _data: {
            key: { remoteJid: GRUPO, fromMe: true, id: MSG_ID },
            receipt: { userJid: "5511977776666@s.whatsapp.net", readTimestamp: 1767000020 },
          },
        },
      } as WahaEnvelope,
      "req-lid-read",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 3, delivered_at: entregueEm });
    expect(typeof filas[0]?.read_at).toBe("string");
  });

  it("eco com @c.us recebe o recibo que chega com @lid no 4º segmento", async () => {
    const filas = [linha({ id: "m-cus", external_id: ID_QUATRO_PARTES, sent_via: "external_device" })];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        me: ME,
        payload: { id: `true_${GRUPO}_${MSG_ID}_${ME.lid}`, from: GRUPO, fromMe: true, ack: 3, ackName: "READ" },
      } as WahaEnvelope,
      "req-cus-read",
    );
    expect(filas[0]).toMatchObject({ status: "read", ack: 3 });
  });

  it("recibo com me não altera outro grupo, outro msgId, outro participante, recebida, outra sessão nem outra organização", async () => {
    const outroGrupo = "120363000000000002@g.us";
    const eco = `true_${GRUPO}_${MSG_ID}_${ME.lid}`;
    const filas = [
      linha({ id: "alvo", external_id: eco }),
      linha({ id: "outro-grupo", external_id: `true_${outroGrupo}_${MSG_ID}_${ME.lid}` }),
      linha({ id: "outro-msgid", external_id: `true_${GRUPO}_${MSG_ID}9_${ME.lid}` }),
      linha({ id: "outro-participante", external_id: `true_${GRUPO}_${MSG_ID}_999@lid` }),
      linha({ id: "recebida", external_id: `false_${GRUPO}_${MSG_ID}_${ME.lid}` }),
      linha({ id: "outra-sessao", channel_session_id: SESSAO_2.id, external_id: eco }),
      linha({ id: "outra-org", organization_id: ORG_B, external_id: eco }),
    ];
    const { admin } = banco(filas);

    await dispatchWahaEvent(
      admin as never,
      SESSAO_1 as never,
      {
        event: "message.ack.group",
        session: "default",
        me: ME,
        payload: { id: ID_QUATRO_PARTES, from: GRUPO, fromMe: true, ack: 3, ackName: "READ" },
      } as WahaEnvelope,
      "req-lid-iso",
    );

    expect(filas[0]).toMatchObject({ id: "alvo", status: "read", ack: 3 });
    for (const outra of filas.slice(1)) {
      expect(outra, outra.id).toMatchObject({ status: "sent", ack: 0, delivered_at: null, read_at: null });
    }
  });

  it.each([undefined, null, "lixo", { id: ME.id, lid: "" }, { id: 1, lid: {} }])(
    "me ausente ou malformado (%j) não impede o recibo da mensagem enviada pelo CRM",
    async (me) => {
      const filas = [linha()];
      const { admin } = banco(filas);

      await dispatchWahaEvent(
        admin as never,
        SESSAO_1 as never,
        {
          event: "message.ack.group",
          session: "default",
          me,
          payload: { id: ID_QUATRO_PARTES, from: GRUPO, fromMe: true, ack: 3, ackName: "READ" },
        } as WahaEnvelope,
        "req-sem-me",
      );
      expect(filas[0]).toMatchObject({ status: "read", ack: 3 });
    },
  );
});
