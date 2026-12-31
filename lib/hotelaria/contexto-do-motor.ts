/**
 * `{{reserva.*}}` no motor de automação — a reserva que a regra enxerga.
 *
 * Plano: T5 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * `lib/automation/engine.ts` (`buildContext`) chama `reservaDoContexto` nos
 * eventos `hotelaria.*` e em `satisfaction.rated`, e põe o resultado em
 * `context.reserva`. É dali que saem `{{reserva.quarto}}`, `{{reserva.hotel}}`,
 * `{{reserva.link_de_avaliacao}}` — e a condição `event.propriedade_id`.
 *
 * ═══ QUAL RESERVA ═══
 *
 * Com `reservaId` (todo evento `hotelaria.*` traz o da linha gravada) é aquela,
 * conferida contra a organização. Só com o contato (a nota da pesquisa de
 * satisfação não sabe de reserva) vale a RESERVA DE REFERÊNCIA:
 *
 *   1. a hospedada (quem está no hotel agora);
 *   2. a finalizada cuja saída foi nos últimos 7 dias (a mais recente) — é o
 *      "obrigado pela estadia" e o pedido de avaliação;
 *   3. a confirmada ou pendente que ainda vai chegar (a mais próxima).
 *
 * Nada disso → `null`, e a regra roda sem `reserva` (o token sai vazio, como
 * todo caminho ausente na automação).
 *
 * ═══ ERRO DE BANCO LANÇA ═══
 *
 * A leitura que falha NÃO vira `null`: a regra rodaria e o hóspede leria
 * "Seu quarto é ." numa mensagem que não volta. O erro sobe pelo
 * `buildContext` e o evento é tentado de novo pelo despachante.
 *
 * ═══ DESLIGADO NÃO LÊ ═══
 *
 * Hotelaria desligada (módulo não instalado ou a empresa não ligou) devolve
 * `null` SEM consultar `hotelaria_reservas`: na instalação sem o módulo a
 * tabela nem existe, e a nota de um consultório não pode pagar ida ao banco
 * por um módulo que ninguém usa ali.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { diaLocal, fusoDaOrganizacao } from "@/lib/automation/cron-de-data";
import type { StatusCanonico } from "@/lib/hotelaria/contrato";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";

export type VariaveisDaReserva = {
  id: string;
  propriedade_id: string;
  quarto: string;
  /** `YYYY-MM-DD` — o texto usa `{{reserva.chegada|data}}` para formatar. */
  chegada: string;
  saida: string;
  hotel: string;
  link_de_avaliacao: string;
  status: StatusCanonico;
};

/** Quantos dias depois da saída a finalizada ainda é "a estadia" do hóspede. */
export const DIAS_DA_FINALIZADA_RECENTE = 7;

/** Teto da busca por contato: um hóspede de verdade não tem mais que isso aberto. */
const TETO_DE_RESERVAS_DO_CONTATO = 50;

const COLUNAS = "id, propriedade_id, contact_id, status, chegada, saida, quarto, checkout_em";

type LinhaDaReserva = {
  id: string;
  propriedade_id: string;
  contact_id: string | null;
  status: StatusCanonico;
  chegada: string;
  saida: string;
  quarto: string | null;
  checkout_em: string | null;
};

type LinhaDaPropriedade = {
  id: string;
  nome: string;
  fuso: string | null;
  link_de_avaliacao: string | null;
};

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

function hojeNoFuso(agora: Date, fuso: string | null): string {
  try {
    return diaLocal(agora, fusoDaOrganizacao(fuso));
  } catch {
    // Fuso digitado errado não derruba a regra: o padrão do produto decide.
    return diaLocal(agora, fusoDaOrganizacao(null));
  }
}

/** O dia da saída de verdade: o check-out registrado, ou a saída prevista. */
function diaDaSaida(reserva: LinhaDaReserva, fuso: string | null): string {
  if (reserva.checkout_em) {
    const instante = new Date(reserva.checkout_em);
    if (!Number.isNaN(instante.getTime())) return hojeNoFuso(instante, fuso);
  }
  return reserva.saida;
}

/**
 * A reserva de referência entre as do contato (regra no cabeçalho). Pura —
 * recebe o fuso de cada hotel, porque "hoje" é o do hotel e não o do servidor.
 */
export function reservaDeReferencia(
  reservas: readonly LinhaDaReserva[],
  fusoDoHotel: (propriedadeId: string) => string | null,
  agora: Date,
): LinhaDaReserva | null {
  const hospedadas = reservas
    .filter((r) => r.status === "hospedada")
    .sort((a, b) => b.chegada.localeCompare(a.chegada));
  if (hospedadas[0]) return hospedadas[0];

  const finalizadas = reservas
    .filter((r) => r.status === "finalizada")
    .map((r) => {
      const fuso = fusoDoHotel(r.propriedade_id);
      return { r, saida: diaDaSaida(r, fuso), hoje: hojeNoFuso(agora, fuso) };
    })
    .filter(({ saida, hoje }) => {
      const passados = diasEntre(saida, hoje);
      return passados >= 0 && passados <= DIAS_DA_FINALIZADA_RECENTE;
    })
    .sort((a, b) => b.saida.localeCompare(a.saida));
  if (finalizadas[0]) return finalizadas[0].r;

  const futuras = reservas
    .filter((r) => r.status === "confirmada" || r.status === "pendente")
    .filter((r) => r.chegada >= hojeNoFuso(agora, fusoDoHotel(r.propriedade_id)))
    .sort((a, b) => a.chegada.localeCompare(b.chegada));
  return futuras[0] ?? null;
}

export async function reservaDoContexto(
  admin: SupabaseClient,
  orgId: string,
  alvo: { reservaId?: string | null; contactId?: string | null },
  agora: Date,
): Promise<VariaveisDaReserva | null> {
  const reservaId = alvo.reservaId?.trim() || null;
  const contactId = alvo.contactId?.trim() || null;
  if (!reservaId && !contactId) return null;
  if (!(await hotelariaLigada(admin, orgId))) return null;

  let reserva: LinhaDaReserva | null = null;
  let propriedades = new Map<string, LinhaDaPropriedade>();

  if (reservaId) {
    const { data, error } = await admin
      .from("hotelaria_reservas")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .eq("id", reservaId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    reserva = (data as LinhaDaReserva | null) ?? null;
    if (reserva) propriedades = await lerPropriedades(admin, orgId, [reserva.propriedade_id]);
  } else if (contactId) {
    const { data, error } = await admin
      .from("hotelaria_reservas")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .eq("contact_id", contactId)
      .in("status", ["hospedada", "finalizada", "confirmada", "pendente"])
      .order("chegada", { ascending: false })
      .limit(TETO_DE_RESERVAS_DO_CONTATO);
    if (error) throw new Error(error.message);
    const candidatas = (data ?? []) as LinhaDaReserva[];
    if (candidatas.length === 0) return null;
    propriedades = await lerPropriedades(admin, orgId, [...new Set(candidatas.map((r) => r.propriedade_id))]);
    reserva = reservaDeReferencia(candidatas, (id) => propriedades.get(id)?.fuso ?? null, agora);
  }

  if (!reserva) return null;
  const hotel = propriedades.get(reserva.propriedade_id);
  return {
    id: reserva.id,
    propriedade_id: reserva.propriedade_id,
    quarto: reserva.quarto ?? "",
    chegada: reserva.chegada,
    saida: reserva.saida,
    hotel: hotel?.nome ?? "",
    link_de_avaliacao: hotel?.link_de_avaliacao ?? "",
    status: reserva.status,
  };
}

async function lerPropriedades(
  admin: SupabaseClient,
  orgId: string,
  ids: string[],
): Promise<Map<string, LinhaDaPropriedade>> {
  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select("id, nome, fuso, link_de_avaliacao")
    .eq("organization_id", orgId)
    .in("id", ids);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as LinhaDaPropriedade[]).map((p) => [p.id, p]));
}
