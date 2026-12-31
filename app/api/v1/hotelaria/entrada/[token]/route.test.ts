import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/autenticacao";
import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";
import type * as Ingestao from "@/lib/hotelaria/ingestao";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({
  banco: null as unknown as ReturnType<typeof bancoFalsoDaHotelaria>,
  ligada: new Map<string, boolean>(),
  segredos: new Map<string, string>(),
  processar: null as null | ((...args: unknown[]) => Promise<unknown>),
  logErro: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco.cliente }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligada.get(orgId) ?? false,
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async (_db: unknown, cifrado: string) => estado.segredos.get(cifrado) ?? null,
}));
vi.mock("@/lib/hotelaria/ingestao", async (original) => {
  const real = await original<typeof Ingestao>();
  return {
    ...real,
    processarEntrega: (...args: Parameters<typeof real.processarEntrega>) =>
      estado.processar ? estado.processar(...args) : real.processarEntrega(...args),
  };
});
vi.mock("@/lib/logger", () => ({
  logger: { error: estado.logErro, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROP = "22222222-2222-4222-8222-222222222222";
const SEGREDO = "segredo-da-pousada-do-farol-0123456789";
const TOKEN_BASE = "tokpousadadofarol000000000000000";

const mapeamento = {
  campos: {
    id_externo: { caminho: "id" },
    status: { caminho: "status" },
    chegada: { caminho: "checkin" },
    saida: { caminho: "checkout" },
    "hospede.nome": { caminho: "guest.name" },
    "hospede.telefone": { caminho: "guest.phone" },
  },
  status: { confirmed: "confirmada" },
};

let sequenciaDeToken = 0;
function novoToken(): string {
  sequenciaDeToken += 1;
  return `${TOKEN_BASE}${String(sequenciaDeToken).padStart(6, "0")}`;
}

function semearPropriedade(token: string, extra: Record<string, unknown> = {}) {
  estado.banco.semear("hotelaria_propriedades", [
    {
      id: PROP,
      organization_id: ORG,
      nome: "Pousada do Farol",
      fuso: "America/Sao_Paulo",
      adaptador: "universal",
      mapeamento,
      funil_id: null,
      etapa_por_status: {},
      falhas_seguidas: 0,
      capturando_amostra: false,
      amostra: null,
      amostra_em: null,
      channel_session_id: null,
      ativa: true,
      path_token: token,
      segredo_cifrado: "cifra-1",
      credenciais_cifradas: null,
      ...extra,
    },
  ]);
}

function entrega(token: string, corpo: string, cabecalhos: Record<string, string> = {}) {
  return POST(
    new NextRequest(`http://localhost/api/v1/hotelaria/entrada/${token}`, {
      method: "POST",
      body: corpo,
      headers: { "content-type": "application/json", ...cabecalhos },
    }),
    { params: Promise.resolve({ token }) },
  );
}

function assinada(token: string, corpo: string, segredo = SEGREDO) {
  return entrega(token, corpo, { [HEADER_ASSINATURA_DE_ENTRADA]: createHmac("sha256", segredo).update(corpo).digest("hex") });
}

const RESERVA_OK = JSON.stringify({
  id: "R-1",
  status: "confirmed",
  checkin: "2027-01-10",
  checkout: "2027-01-12",
  guest: { name: "Ana", phone: "+5511999990000" },
  organization_id: "33333333-3333-4333-8333-333333333333",
});

beforeEach(() => {
  estado.banco = bancoFalsoDaHotelaria();
  estado.ligada = new Map([[ORG, true]]);
  estado.segredos = new Map([["cifra-1", SEGREDO]]);
  estado.processar = null;
  estado.logErro.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/v1/hotelaria/entrada/{token}", () => {
  it("hotelaria desligada é 404, com o mesmo corpo de token desconhecido", async () => {
    const token = novoToken();
    semearPropriedade(token);
    estado.ligada.set(ORG, false);

    const desligada = await assinada(token, RESERVA_OK);
    const desconhecido = await assinada(novoToken(), RESERVA_OK);

    expect(desligada.status).toBe(404);
    expect(desconhecido.status).toBe(404);
    expect(await desligada.json()).toEqual(await desconhecido.json());
    expect(desligada.headers.get("X-Request-Id")).toBeTruthy();
    expect(estado.banco.escritas()).toEqual([]);
  });

  it("propriedade desativada também é o mesmo 404", async () => {
    const token = novoToken();
    semearPropriedade(token, { ativa: false });
    const r = await assinada(token, RESERVA_OK);
    const desconhecido = await assinada(novoToken(), RESERVA_OK);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(await desconhecido.json());
  });

  it("segredo errado é 401 e nada é gravado", async () => {
    const token = novoToken();
    semearPropriedade(token);
    const r = await assinada(token, RESERVA_OK, "outro-segredo-qualquer-0000000000");
    expect(r.status).toBe(401);
    expect(estado.banco.escritas()).toEqual([]);
    expect(estado.banco.linhas("hotelaria_propriedades")[0]!.falhas_seguidas).toBe(0);
  });

  it("segredo que não decifra é 401 e vai ao log", async () => {
    const token = novoToken();
    semearPropriedade(token, { segredo_cifrado: "cifra-quebrada" });
    const r = await assinada(token, RESERVA_OK);
    expect(r.status).toBe(401);
    expect(estado.logErro).toHaveBeenCalled();
    expect(estado.banco.escritas()).toEqual([]);
  });

  it("422 lista o campo que faltou e grava recibo recusado", async () => {
    const token = novoToken();
    semearPropriedade(token);
    const semChegada = JSON.stringify({ id: "R-1", status: "confirmed", checkout: "2027-01-12", guest: { name: "Ana" } });

    const r = await assinada(token, semChegada);
    const json = await r.json();

    expect(r.status).toBe(422);
    expect(json.error.code).toBe("hotelaria_translation_failed");
    expect(json.error.details.erros).toEqual([{ indice: 0, campo: "chegada", motivo: "obrigatório" }]);
    const recibos = estado.banco.linhas("hotelaria_recebimentos");
    expect(recibos).toHaveLength(1);
    expect(recibos[0]).toMatchObject({
      organization_id: ORG,
      propriedade_id: PROP,
      origem: "webhook",
      estado: "recusado",
      erro: "chegada: obrigatório",
    });
    expect(estado.banco.linhas("hotelaria_propriedades")[0]!.falhas_seguidas).toBe(1);
  });

  it("corpo que não é JSON é 422 legível e conta como falha", async () => {
    const token = novoToken();
    semearPropriedade(token);
    const r = await assinada(token, "id=R-1&status=confirmed");
    const json = await r.json();
    expect(r.status).toBe(422);
    expect(json.error.details.erros).toEqual([{ indice: 0, campo: "entrega", motivo: "o corpo não é um JSON válido" }]);
    expect(estado.banco.linhas("hotelaria_recebimentos")[0]).toMatchObject({ estado: "recusado" });
    expect(estado.banco.linhas("hotelaria_propriedades")[0]!.falhas_seguidas).toBe(1);
  });

  it("capturando amostra: guarda o corpo, responde amostra_capturada e não soma falha", async () => {
    const token = novoToken();
    semearPropriedade(token, { capturando_amostra: true, falhas_seguidas: 2 });
    const corpoDoPms = JSON.stringify({ qualquer: "formato", reserva: { numero: 7 } });

    const r = await assinada(token, corpoDoPms);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ data: { amostra_capturada: true } });
    const prop = estado.banco.linhas("hotelaria_propriedades")[0]!;
    expect(prop.amostra).toEqual({ qualquer: "formato", reserva: { numero: 7 } });
    expect(typeof prop.amostra_em).toBe("string");
    expect(prop.falhas_seguidas).toBe(2);
    expect(estado.banco.linhas("hotelaria_recebimentos")).toEqual([]);
    const update = estado.banco.escritas().find((c) => c.tabela === "hotelaria_propriedades");
    expect(update?.filtros).toEqual(expect.arrayContaining([["organization_id", ORG], ["id", PROP]]));
  });

  it("o cabeçalho do segredo autentica como a Cloudbeds manda; a organização vem do token, não do corpo", async () => {
    const token = novoToken();
    semearPropriedade(token);
    const chamadas: unknown[] = [];
    estado.processar = async (_db, entrada) => {
      chamadas.push(entrada);
      return { http: 200, recibos: [{ external_id: "R-1", estado: "processado", reserva_id: "res-1" }] };
    };

    const r = await entrega(token, RESERVA_OK, { [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO });

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      data: { recibos: [{ external_id: "R-1", estado: "processado", reserva_id: "res-1" }], avisos: [] },
    });
    expect(r.headers.get("X-Request-Id")).toBeTruthy();
    expect(chamadas).toHaveLength(1);
    const entrada = chamadas[0] as { origem: string; propriedade: { organization_id: string; id: string }; payload: unknown };
    expect(entrada.origem).toBe("webhook");
    expect(entrada.propriedade).toMatchObject({ organization_id: ORG, id: PROP });
    // O segredo não viaja para a ingestão.
    expect(JSON.stringify(entrada)).not.toContain(SEGREDO);
  });

  it("corpo acima de 256 KB é 413", async () => {
    const token = novoToken();
    semearPropriedade(token);
    const grande = JSON.stringify({ x: "a".repeat(256 * 1024) });
    const r = await entrega(token, grande, { [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO });
    expect(r.status).toBe(413);
    expect(estado.banco.escritas()).toEqual([]);
  });

  it("129ª entrega no minuto é 429", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T10:00:05Z"), toFake: ["Date"] });
    const token = novoToken();
    semearPropriedade(token);
    estado.processar = async () => ({ http: 200, recibos: [] });

    // O teto é 120 por minuto: as 120 primeiras passam, da 121ª à 129ª não.
    for (let i = 0; i < 120; i += 1) {
      const r = await entrega(token, RESERVA_OK, { [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO });
      expect(r.status).toBe(200);
    }
    const leiturasAntes = estado.banco.chamadas.length;
    for (let i = 121; i <= 129; i += 1) {
      const r = await entrega(token, RESERVA_OK, { [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO });
      expect(r.status).toBe(429);
      expect(r.headers.get("Retry-After")).toBe("60");
    }
    // Recusadas antes de ler o banco.
    expect(estado.banco.chamadas.length).toBe(leiturasAntes);
  });

  it("token fora do formato é o mesmo 404, sem ler o banco", async () => {
    const r = await assinada("curto", RESERVA_OK);
    const desconhecido = await assinada(novoToken(), RESERVA_OK);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(await desconhecido.json());
  });
});
