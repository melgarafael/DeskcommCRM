import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AdaptadorDePms } from "@/lib/hotelaria/adaptadores/porta";
import type { ReservaCanonica } from "@/lib/hotelaria/contrato";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({
  ligadas: new Set<string>(),
  entregas: [] as Array<Record<string, unknown>>,
  respostaDaIngestao: null as null | ((payload: unknown) => unknown),
}));

vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligadas.has(orgId),
}));
vi.mock("@/lib/hotelaria/ingestao", () => ({
  processarEntrega: async (_db: unknown, entrada: Record<string, unknown>) => {
    estado.entregas.push(entrada);
    if (estado.respostaDaIngestao) return estado.respostaDaIngestao(entrada.payload);
    const lista = entrada.payload as ReservaCanonica[];
    return { http: 200, recibos: lista.map((r) => ({ external_id: r.id_externo, estado: "processado", reserva_id: `res-${r.id_externo}` })) };
  },
}));

import { LIMITE_DE_FALHAS } from "@/lib/hotelaria/avisos";
import { sincronizarUmaPropriedade } from "@/lib/hotelaria/sincronizacao";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "33333333-3333-4333-8333-333333333333";
const AGORA = new Date("2027-01-01T12:00:00Z");

function reserva(id: string): ReservaCanonica {
  return { id_externo: id, status: "confirmada", chegada: "2027-01-10", saida: "2027-01-12", hospede: { nome: "Ana" } };
}

function adaptadorQueSincroniza(gerar: (desde: Date) => AsyncIterable<ReservaCanonica>): AdaptadorDePms & { pedidos: Date[] } {
  const pedidos: Date[] = [];
  return {
    id: "pms_teste",
    nome: "PMS de teste",
    descricao: "só para o teste",
    pedidos,
    sincronizar(_ctx, desde) {
      pedidos.push(desde);
      return gerar(desde);
    },
  };
}

async function* lista(...rs: ReservaCanonica[]) {
  for (const r of rs) yield r;
}

function propriedade(id: string, org: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: org,
    nome: `Hotel ${id}`,
    fuso: "America/Sao_Paulo",
    adaptador: "pms_teste",
    mapeamento: {},
    funil_id: null,
    etapa_por_status: {},
    falhas_seguidas: 0,
    capturando_amostra: false,
    channel_session_id: null,
    ativa: true,
    credenciais_cifradas: null,
    ultima_sincronizacao_em: null,
    ultimo_erro_em: null,
    ...extra,
  };
}

let banco: ReturnType<typeof bancoFalsoDaHotelaria>;

beforeEach(() => {
  banco = bancoFalsoDaHotelaria({ varreduraSemOrganizacao: ["hotelaria_propriedades"] });
  estado.ligadas = new Set([ORG_A, ORG_B]);
  estado.entregas = [];
  estado.respostaDaIngestao = null;
});

describe("sincronizarUmaPropriedade", () => {
  it("sem adaptador que sincronize, sai sem ler tabela nenhuma", async () => {
    const r = await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { agora: AGORA });
    expect(r).toEqual({ examinadas: 0, reservas_lidas: 0, processadas: 0, falhas: 0 });
    expect(banco.chamadas).toEqual([]);
  });

  it("uma propriedade por rodada, a há mais tempo sem tentativa primeiro, e pula empresa desligada", async () => {
    const pms = adaptadorQueSincroniza(() => lista(reserva("R-1"), reserva("R-2")));
    banco.semear("hotelaria_propriedades", [
      propriedade("p-recente", ORG_A, { ultima_sincronizacao_em: "2027-01-01T11:00:00Z" }),
      propriedade("p-desligada", ORG_B),
      propriedade("p-antiga", ORG_A, { ultima_sincronizacao_em: "2027-01-01T08:00:00Z" }),
    ]);
    estado.ligadas.delete(ORG_B);

    const r = await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { adaptadores: { pms_teste: pms }, agora: AGORA });

    expect(r).toEqual({ examinadas: 1, reservas_lidas: 2, processadas: 2, falhas: 0 });
    expect(estado.entregas).toHaveLength(1);
    expect(estado.entregas[0]).toMatchObject({ origem: "sincronizacao", canonico: true, propriedade: { id: "p-antiga", organization_id: ORG_A } });
    // A janela começa 10 minutos antes da última sincronização boa.
    expect(pms.pedidos).toEqual([new Date("2027-01-01T07:50:00Z")]);
    const gravada = banco.linhas("hotelaria_propriedades").find((p) => p.id === "p-antiga")!;
    expect(gravada.ultima_sincronizacao_em).toBe(AGORA.toISOString());
    // Toda escrita cita a organização (o dublê lança se não citar).
    for (const e of banco.escritas()) expect(e.filtros).toContainEqual(["organization_id", ORG_A]);
  });

  it("PMS que falha: registra o erro, soma a falha, não avança a janela e não lança; a próxima rodada é da outra", async () => {
    let chamadas = 0;
    const pms = adaptadorQueSincroniza(() => {
      chamadas += 1;
      if (chamadas === 1) {
        return (async function* () {
          throw new Error("HTTP 503");
        })();
      }
      return lista();
    });
    banco.semear("hotelaria_propriedades", [
      propriedade("p-1", ORG_A),
      propriedade("p-2", ORG_A, { ultima_sincronizacao_em: "2027-01-01T08:00:00Z" }),
    ]);

    const r1 = await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { adaptadores: { pms_teste: pms }, agora: AGORA });
    expect(r1).toEqual({ examinadas: 1, reservas_lidas: 0, processadas: 0, falhas: 1 });
    const p1 = banco.linhas("hotelaria_propriedades").find((p) => p.id === "p-1")!;
    expect(p1.falhas_seguidas).toBe(1);
    expect(p1.ultimo_erro_em).toBe(AGORA.toISOString());
    expect(String(p1.ultimo_erro)).toContain("HTTP 503");
    expect(p1.ultima_sincronizacao_em).toBeNull();

    const depois = new Date(AGORA.getTime() + 10 * 60 * 1000);
    await sincronizarUmaPropriedade(banco.cliente as never, "req-2", { adaptadores: { pms_teste: pms }, agora: depois });
    const p2 = banco.linhas("hotelaria_propriedades").find((p) => p.id === "p-2")!;
    expect(p2.ultima_sincronizacao_em).toBe(depois.toISOString());
  });

  it("falhas seguidas abrem o aviso na travessia do limite; a rodada boa sem reservas zera e fecha", async () => {
    const quebrado = adaptadorQueSincroniza(() =>
      (async function* () {
        throw new Error("fora do ar");
      })(),
    );
    banco.semear("hotelaria_propriedades", [propriedade("p-1", ORG_A, { falhas_seguidas: LIMITE_DE_FALHAS - 1 })]);

    await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { adaptadores: { pms_teste: quebrado }, agora: AGORA });
    const avisos = banco.linhas("agent_inbox_items");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ organization_id: ORG_A, status: "open", ref_id: "p-1" });

    const bom = adaptadorQueSincroniza(() => lista());
    await sincronizarUmaPropriedade(banco.cliente as never, "req-2", { adaptadores: { pms_teste: bom }, agora: new Date(AGORA.getTime() + 60_000) });
    expect(banco.linhas("hotelaria_propriedades")[0]!.falhas_seguidas).toBe(0);
    expect(banco.linhas("agent_inbox_items")[0]!.status).toBe("resolved");
  });

  it("para em 1000 reservas por rodada", async () => {
    const infinito = adaptadorQueSincroniza(() =>
      (async function* () {
        for (let i = 0; ; i += 1) yield reserva(`R-${i}`);
      })(),
    );
    banco.semear("hotelaria_propriedades", [propriedade("p-1", ORG_A)]);
    const r = await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { adaptadores: { pms_teste: infinito }, agora: AGORA });
    expect(r.reservas_lidas).toBe(1000);
    expect((estado.entregas[0]!.payload as unknown[]).length).toBe(1000);
  });

  it("lista recusada pela ingestão não avança a janela", async () => {
    estado.respostaDaIngestao = () => ({ http: 422, recibos: [], erros: [{ indice: 0, campo: "chegada", motivo: "obrigatório" }] });
    const pms = adaptadorQueSincroniza(() => lista(reserva("R-1")));
    banco.semear("hotelaria_propriedades", [propriedade("p-1", ORG_A)]);
    const r = await sincronizarUmaPropriedade(banco.cliente as never, "req-1", { adaptadores: { pms_teste: pms }, agora: AGORA });
    expect(r.falhas).toBe(1);
    expect(banco.linhas("hotelaria_propriedades")[0]!.ultima_sincronizacao_em).toBeNull();
  });
});
