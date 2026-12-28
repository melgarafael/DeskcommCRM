/**
 * As duas leituras da hotelaria que a IA usa no turno (T8 do plano da hotelaria).
 *
 * O que prende: a recusa `fora_da_conversa` antes de ir ao banco, o corte por
 * organização (service role), o "sem consulta automática" com a orientação exata
 * quando o adaptador do hotel não oferece disponibilidade, e o filtro de
 * capacidade que some com as duas ferramentas para quem não ligou a hotelaria.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDosAdaptadores from "@/lib/hotelaria/adaptadores";
import type { AdaptadorDePms, ConsultaDeDisponibilidade } from "@/lib/hotelaria/adaptadores/porta";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({
  ligadas: new Set<string>(),
  consultas: [] as unknown[],
  ofertas: [] as unknown[],
  falhar: false,
}));

vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligadas.has(orgId),
}));

// Um adaptador de PMS de mentira, COM consulta de disponibilidade, ao lado dos
// reais (o universal continua sendo o de verdade).
vi.mock("@/lib/hotelaria/adaptadores", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloDosAdaptadores>();
  const comConsulta: AdaptadorDePms = {
    id: "com_consulta",
    nome: "PMS com consulta",
    descricao: "adaptador de teste",
    async disponibilidade(_ctx, consulta: ConsultaDeDisponibilidade) {
      estado.consultas.push(consulta);
      if (estado.falhar) throw new Error("PMS fora do ar");
      return estado.ofertas as never;
    },
  };
  return {
    ...real,
    adaptadorDe: (id: string) => (id === "com_consulta" ? comConsulta : real.adaptadorDe(id)),
  };
});

import { deCapacidadeDesligada, deModuloDesligado } from "@/lib/mcp/tools/catalog";
import { catalogEntry } from "@/lib/mcp/tools/catalog";
import type { McpContext } from "@/lib/mcp/types";

import { crmHotelariaDisponibilidade, crmHotelariaReservasDoHospede, hotelariaTools } from "./hotelaria";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const HOTEL = "33333333-3333-4333-8333-333333333333";
const HOTEL_2 = "55555555-5555-4555-8555-555555555555";
const HOTEL_DE_OUTRA = "66666666-6666-4666-8666-666666666666";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const OUTRO_CONTATO = "77777777-7777-4777-8777-777777777777";

const ORIENTACAO =
  "Este hotel não tem consulta automática de quartos. Diga ao hóspede que a recepção confirma a disponibilidade e passe a conversa para a equipe.";

let banco: ReturnType<typeof bancoFalsoDaHotelaria>;

function ctx(extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "ai_agent", id: "run-1", agent_id: "agent-1" },
    apiTokenId: "88888888-8888-4888-8888-888888888888",
    requestId: "99999999-9999-4999-8999-999999999999",
    supabase: banco.cliente as never,
    ...extra,
  } as McpContext;
}

function reserva(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: ORG,
    propriedade_id: HOTEL,
    external_id: `PMS-${id}`,
    contact_id: CONTATO,
    status: "confirmada",
    chegada: "2026-12-20",
    saida: "2026-12-23",
    quarto: "214",
    tipo_de_quarto: "Duplo vista mar",
    adultos: 2,
    criancas: 1,
    valor_em_aberto_cents: 45000,
    currency: "BRL",
    observacoes: "alergia a camarão — não repassar",
    ...extra,
  };
}

function hotel(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: ORG,
    nome: "Hotel Mar",
    fuso: "America/Sao_Paulo",
    adaptador: "universal",
    mapeamento: {},
    etapa_por_status: {},
    falhas_seguidas: 0,
    capturando_amostra: false,
    channel_session_id: null,
    funil_id: null,
    credenciais_cifradas: null,
    ativa: true,
    ...extra,
  };
}

beforeEach(() => {
  estado.ligadas = new Set([ORG]);
  estado.consultas = [];
  estado.ofertas = [];
  estado.falhar = false;
  banco = bancoFalsoDaHotelaria();
});

/** O hotel padrão da empresa; quem precisa de outro adaptador semeia o seu. */
function semearHotelMar(extra: Record<string, unknown> = {}) {
  banco.semear("hotelaria_propriedades", [hotel(HOTEL, extra)]);
}

describe("catálogo", () => {
  it("as duas são leitura segura do módulo e da capacidade hotelaria", () => {
    for (const nome of ["crm_hotelaria_reservas_do_hospede", "crm_hotelaria_disponibilidade"]) {
      const e = catalogEntry(nome);
      expect(e, nome).toBeDefined();
      expect(e?.category).toBe("read");
      expect(e?.risco).toBe("seguro");
      expect(e?.modulo).toBe("hotelaria");
      expect(e?.capacidade).toBe("hotelaria");
    }
    expect(catalogEntry("crm_hotelaria_reservas_do_hospede")?.rotulo).toBe("Ver as reservas do hóspede");
    expect(catalogEntry("crm_hotelaria_disponibilidade")?.rotulo).toBe("Consultar quartos disponíveis no hotel");
    expect(hotelariaTools.map((t) => t.name)).toEqual([
      "crm_hotelaria_reservas_do_hospede",
      "crm_hotelaria_disponibilidade",
    ]);
  });

  it("sem a capacidade hotelaria, a ferramenta não existe para a empresa", () => {
    expect(deCapacidadeDesligada("crm_hotelaria_reservas_do_hospede", [])).toBe(true);
    expect(deCapacidadeDesligada("crm_hotelaria_disponibilidade", [])).toBe(true);
    expect(deCapacidadeDesligada("crm_hotelaria_reservas_do_hospede", ["hotelaria"])).toBe(false);
  });

  it("sem o módulo instalado, também não", () => {
    expect(deModuloDesligado("crm_hotelaria_disponibilidade", [])).toBe(true);
    expect(deModuloDesligado("crm_hotelaria_disponibilidade", ["hotelaria"])).toBe(false);
  });
});

describe("crm_hotelaria_reservas_do_hospede", () => {
  it("contato do turno diferente → fora_da_conversa, sem ir ao banco", async () => {
    banco.semear("hotelaria_reservas", [reserva("r1", { contact_id: OUTRO_CONTATO })]);
    const r = (await crmHotelariaReservasDoHospede.handler(
      { contact_id: OUTRO_CONTATO },
      ctx({ contatoDoTurno: CONTATO }),
    )) as { permitido: boolean; motivo: string };
    expect(r.permitido).toBe(false);
    expect(r.motivo).toBe("fora_da_conversa");
    expect(banco.chamadas).toEqual([]);
  });

  it("devolve as reservas do contato com o nome do hotel — e nada de observações", async () => {
    semearHotelMar();
    banco.semear("hotelaria_reservas", [reserva("r1")]);
    const r = (await crmHotelariaReservasDoHospede.handler(
      { contact_id: CONTATO },
      ctx({ contatoDoTurno: CONTATO }),
    )) as { reservas: Record<string, unknown>[] };
    expect(r.reservas).toEqual([
      {
        hotel: "Hotel Mar",
        status: "confirmada",
        chegada: "2026-12-20",
        saida: "2026-12-23",
        quarto: "214",
        tipo_de_quarto: "Duplo vista mar",
        adultos: 2,
        criancas: 1,
        valor_em_aberto_cents: 45000,
        currency: "BRL",
      },
    ]);
    expect(JSON.stringify(r)).not.toContain("camarão");
  });

  it("só reservas da organização do contexto (o mesmo contato em outra empresa não vaza)", async () => {
    semearHotelMar();
    banco.semear("hotelaria_propriedades", [hotel(HOTEL_DE_OUTRA, { organization_id: OUTRA, nome: "Hotel Alheio" })]);
    banco.semear("hotelaria_reservas", [
      reserva("minha"),
      reserva("alheia", { organization_id: OUTRA, propriedade_id: HOTEL_DE_OUTRA, chegada: "2027-01-05", saida: "2027-01-06" }),
    ]);
    const r = (await crmHotelariaReservasDoHospede.handler({ contact_id: CONTATO }, ctx())) as {
      reservas: { hotel: string }[];
    };
    expect(r.reservas.map((x) => x.hotel)).toEqual(["Hotel Mar"]);
    const leituras = banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"));
    expect(leituras.length).toBeGreaterThan(0);
    for (const c of leituras) {
      expect(c.filtros, c.tabela).toContainEqual(["organization_id", ORG]);
    }
  });

  it("no máximo 10, a chegada mais recente primeiro", async () => {
    semearHotelMar();
    banco.semear(
      "hotelaria_reservas",
      Array.from({ length: 12 }, (_, i) => {
        const dia = String(i + 1).padStart(2, "0");
        return reserva(`r${i}`, { chegada: `2027-01-${dia}`, saida: `2027-01-${dia}` });
      }),
    );
    const r = (await crmHotelariaReservasDoHospede.handler({ contact_id: CONTATO }, ctx())) as {
      reservas: { chegada: string }[];
    };
    expect(r.reservas).toHaveLength(10);
    expect(r.reservas[0]?.chegada).toBe("2027-01-12");
  });

  it("hotelaria desligada na empresa → recusa, sem ler reserva", async () => {
    estado.ligadas.clear();
    banco.semear("hotelaria_reservas", [reserva("r1")]);
    const r = (await crmHotelariaReservasDoHospede.handler({ contact_id: CONTATO }, ctx())) as { error: string };
    expect(r.error).toMatch(/hotelaria está desligada/i);
    expect(banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });

  it("erro de leitura não vira lista vazia", async () => {
    semearHotelMar();
    // A leitura das reservas devolve erro do PostgREST; o resto é o banco falso.
    const falha = {
      select: () => falha,
      eq: () => falha,
      in: () => falha,
      order: () => falha,
      limit: () => Promise.resolve({ data: null, error: { message: "statement timeout" } }),
    };
    const cliente = {
      from: (t: string) => (t === "hotelaria_reservas" ? falha : banco.cliente.from(t)),
    };
    const erro = await crmHotelariaReservasDoHospede
      .handler({ contact_id: CONTATO }, ctx({ supabase: cliente as never }))
      .then(
        () => null,
        (e: Error) => e,
      );
    // O código da ferramenta segue; o texto que o banco devolveu não vem junto.
    expect(erro?.message).toMatch(/^hotelaria_reservas_falhou: /);
    expect(erro?.message).not.toContain("statement timeout");
  });
});

describe("crm_hotelaria_disponibilidade", () => {
  const consulta = { chegada: "2027-01-10", saida: "2027-01-12", adultos: 2, criancas: 0 };

  it("adaptador universal → sem_consulta_automatica com a orientação exata", async () => {
    semearHotelMar();
    const r = await crmHotelariaDisponibilidade.handler(consulta, ctx());
    expect(r).toEqual({ disponivel: false, motivo: "sem_consulta_automatica", orientacao: ORIENTACAO });
  });

  it("adaptador com consulta → as ofertas do PMS, com o nome do hotel", async () => {
    semearHotelMar({ adaptador: "com_consulta" });
    estado.ofertas = [
      { tipo_de_quarto: "Duplo", disponiveis: 3, preco_total_cents: 120000, moeda: "BRL" },
      { tipo_de_quarto: "Suíte", disponiveis: 0 },
    ];
    const r = (await crmHotelariaDisponibilidade.handler(consulta, ctx())) as {
      disponivel: boolean;
      hotel: string;
      ofertas: unknown[];
    };
    expect(estado.consultas).toEqual([consulta]);
    expect(r.disponivel).toBe(true);
    expect(r.hotel).toBe("Hotel Mar");
    expect(r.ofertas).toEqual(estado.ofertas);
  });

  it("PMS que falha → não afirma nada e manda passar para a equipe", async () => {
    semearHotelMar({ adaptador: "com_consulta" });
    estado.falhar = true;
    const r = (await crmHotelariaDisponibilidade.handler(consulta, ctx())) as {
      disponivel: boolean;
      motivo: string;
      orientacao: string;
    };
    expect(r.disponivel).toBe(false);
    expect(r.motivo).toBe("consulta_falhou");
    expect(r.orientacao).toMatch(/passe a conversa para a equipe/);
  });

  it("propriedade de outra organização é tratada como inexistente", async () => {
    semearHotelMar();
    banco.semear("hotelaria_propriedades", [hotel(HOTEL_DE_OUTRA, { organization_id: OUTRA, adaptador: "com_consulta" })]);
    const r = (await crmHotelariaDisponibilidade.handler(
      { ...consulta, propriedade_id: HOTEL_DE_OUTRA },
      ctx(),
    )) as { disponivel: boolean; motivo: string };
    expect(r.disponivel).toBe(false);
    expect(r.motivo).toBe("hotel_nao_encontrado");
    expect(estado.consultas).toEqual([]);
  });

  it("rede com mais de um hotel e sem propriedade_id → pede para escolher, listando os da empresa", async () => {
    semearHotelMar();
    banco.semear("hotelaria_propriedades", [
      hotel(HOTEL_2, { nome: "Pousada Serra" }),
      hotel(HOTEL_DE_OUTRA, { organization_id: OUTRA, nome: "Hotel Alheio" }),
    ]);
    const r = (await crmHotelariaDisponibilidade.handler(consulta, ctx())) as {
      disponivel: boolean;
      motivo: string;
      hoteis: { id: string; nome: string }[];
    };
    expect(r.disponivel).toBe(false);
    expect(r.motivo).toBe("escolha_o_hotel");
    expect(r.hoteis.map((h) => h.nome).sort()).toEqual(["Hotel Mar", "Pousada Serra"]);
  });

  it("hotel desativado não conta como 'a única ativa'", async () => {
    semearHotelMar();
    banco.semear("hotelaria_propriedades", [hotel(HOTEL_2, { nome: "Pousada Velha", ativa: false })]);
    const r = await crmHotelariaDisponibilidade.handler(consulta, ctx());
    expect(r).toEqual({ disponivel: false, motivo: "sem_consulta_automatica", orientacao: ORIENTACAO });
  });

  it("saída antes da chegada é recusada sem consultar o PMS", async () => {
    semearHotelMar({ adaptador: "com_consulta" });
    const r = (await crmHotelariaDisponibilidade.handler(
      { ...consulta, chegada: "2027-01-12", saida: "2027-01-10" },
      ctx(),
    )) as { error: string };
    expect(r.error).toMatch(/saída/);
    expect(estado.consultas).toEqual([]);
  });

  it("hotelaria desligada na empresa → recusa, sem ler propriedade", async () => {
    semearHotelMar();
    estado.ligadas.clear();
    const r = (await crmHotelariaDisponibilidade.handler(consulta, ctx())) as { error: string };
    expect(r.error).toMatch(/hotelaria está desligada/i);
    expect(banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });
});
