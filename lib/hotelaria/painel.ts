/**
 * O PAINEL DO DIA da hotelaria — quem chega, quem está, quem sai, quem vem nos
 * próximos 7 dias, quem não tem como ser avisado, a nota de cada hotel e o
 * estado da conexão com o sistema de cada um.
 *
 * Plano: T7 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * ─── "Hoje" é o do hotel ────────────────────────────────────────────────────
 * Uma rede com hotel em Manaus e em São Paulo tem dois "hoje" durante uma hora
 * por noite. Cada reserva é comparada com o dia no `fuso` da SUA propriedade;
 * a consulta ao banco usa a janela que cobre todos os fusos (do menor "hoje" ao
 * maior + 7) e a separação fina acontece aqui, por reserva.
 *
 * ─── Por que `hospedados` não olha a data ───────────────────────────────────
 * Hospedado é o que o PMS diz. Um check-out que o sistema do hotel não mandou
 * deixa a reserva `hospedada` com a saída vencida — e é exatamente essa que a
 * recepção precisa ver para cobrar o PMS, então ela continua na lista.
 *
 * ─── Satisfação ─────────────────────────────────────────────────────────────
 * A média das notas respondidas (`satisfacao_do_atendimento`) pedidas ao
 * contato da reserva entre o check-out (ou a saída prevista, sem check-out
 * registrado) e 7 dias depois, para as reservas finalizadas com saída nos
 * últimos 30 dias. Uma nota conta uma vez por hotel, mesmo que caia na janela
 * de duas estadias do mesmo hóspede.
 *
 * Service role: TODA consulta filtra `organization_id` — o painel é da empresa
 * da sessão, e quem chama resolve a organização da sessão, nunca do pedido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { diaLocal, fusoDaOrganizacao } from "@/lib/automation/cron-de-data";
import type { StatusCanonico } from "@/lib/hotelaria/contrato";
import { dataDaAncora } from "@/lib/hotelaria/gatilhos";

export type LinhaDoPainel = {
  reserva_id: string;
  propriedade: string;
  /** Nome do contato; `""` quando a reserva não tem contato (a tela mostra o código). */
  hospede: string;
  /** O código da reserva no sistema do hotel. */
  external_id: string;
  contact_id: string | null;
  /** A conversa mais recente do contato — o destino do link da linha. */
  conversa_id: string | null;
  quarto: string | null;
  chegada: string;
  saida: string;
  status: StatusCanonico;
};

export type EstadoDaConexaoNoPainel = "recebendo" | "com_falha" | "nunca_recebeu";

export type PainelDoDia = {
  chegadasHoje: LinhaDoPainel[];
  hospedados: LinhaDoPainel[];
  saidasHoje: LinhaDoPainel[];
  proximos7Dias: LinhaDoPainel[];
  semContatoAlcancavel: LinhaDoPainel[];
  satisfacaoPorHotel: {
    propriedade_id: string;
    nome: string;
    media: number | null;
    respostas: number;
  }[];
  conexoes: {
    propriedade_id: string;
    nome: string;
    estado: EstadoDaConexaoNoPainel;
    falhas_seguidas: number;
    ultimo_recebimento_em: string | null;
  }[];
};

/** Teto de linhas por consulta: o painel é do DIA, não um relatório. */
const TETO_DE_RESERVAS = 500;
/** Teto de ids por `in(...)`: a lista vai na URL do PostgREST. */
const LOTE_DE_IDS = 100;
const DIAS_DA_SATISFACAO = 30;
const DIAS_DA_JANELA_DA_NOTA = 7;
const DIA_MS = 86_400_000;

const VIVAS: readonly StatusCanonico[] = ["pendente", "confirmada", "hospedada", "finalizada"];
const A_CHEGAR: readonly StatusCanonico[] = ["pendente", "confirmada"];

type Propriedade = {
  id: string;
  nome: string;
  fuso: string | null;
  falhas_seguidas: number | null;
  ultimo_recebimento_em: string | null;
};

type Reserva = {
  id: string;
  propriedade_id: string;
  external_id: string;
  contact_id: string | null;
  status: StatusCanonico;
  chegada: string;
  saida: string;
  quarto: string | null;
  checkout_em: string | null;
};

const COLUNAS_DA_RESERVA =
  "id, propriedade_id, external_id, contact_id, status, chegada, saida, quarto, checkout_em";

export function painelVazio(): PainelDoDia {
  return {
    chegadasHoje: [],
    hospedados: [],
    saidasHoje: [],
    proximos7Dias: [],
    semContatoAlcancavel: [],
    satisfacaoPorHotel: [],
    conexoes: [],
  };
}

/** O dia no fuso do hotel; fuso digitado errado cai no padrão do produto em vez de derrubar o painel. */
function hojeNoFuso(agora: Date, fuso: string | null): string {
  try {
    return diaLocal(agora, fusoDaOrganizacao(fuso));
  } catch {
    return diaLocal(agora, fusoDaOrganizacao(null));
  }
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / DIA_MS);
}

function lotes<T>(itens: readonly T[]): T[][] {
  const saida: T[][] = [];
  for (let i = 0; i < itens.length; i += LOTE_DE_IDS) saida.push(itens.slice(i, i + LOTE_DE_IDS));
  return saida;
}

function falhou(onde: string, erro: { message: string }): never {
  throw new Error(`painel da hotelaria: ${onde}: ${erro.message}`);
}

export function estadoDaConexaoNoPainel(
  p: Pick<Propriedade, "falhas_seguidas" | "ultimo_recebimento_em">,
): EstadoDaConexaoNoPainel {
  // A mesma régua da lista de hotéis (`estadoDaConexao`, T6): uma falha já é falha.
  if (Number(p.falhas_seguidas ?? 0) > 0) return "com_falha";
  return p.ultimo_recebimento_em ? "recebendo" : "nunca_recebeu";
}

export async function painelDoDia(
  admin: SupabaseClient,
  orgId: string,
  agora: Date,
): Promise<PainelDoDia> {
  const { data: dadosDasPropriedades, error: erroDasPropriedades } = await admin
    .from("hotelaria_propriedades")
    .select("id, nome, fuso, falhas_seguidas, ultimo_recebimento_em")
    .eq("organization_id", orgId)
    .order("nome", { ascending: true });
  if (erroDasPropriedades) falhou("propriedades", erroDasPropriedades);
  const propriedades = (dadosDasPropriedades ?? []) as Propriedade[];
  if (propriedades.length === 0) return painelVazio();

  const porId = new Map(propriedades.map((p) => [p.id, p]));
  const hojeDo = new Map(propriedades.map((p) => [p.id, hojeNoFuso(agora, p.fuso)]));
  const dias = [...hojeDo.values()].sort();
  const menorHoje = dias[0]!;
  const maiorHoje = dias[dias.length - 1]!;

  // 1. As reservas do dia e da semana (janela larga; a separação fina é por hotel).
  const { data: doDia, error: erroDoDia } = await admin
    .from("hotelaria_reservas")
    .select(COLUNAS_DA_RESERVA)
    .eq("organization_id", orgId)
    .in("status", [...VIVAS])
    .gte("saida", menorHoje)
    .lte("chegada", dataDaAncora(maiorHoje, -7))
    .order("chegada", { ascending: true })
    .limit(TETO_DE_RESERVAS);
  if (erroDoDia) falhou("reservas do dia", erroDoDia);

  // 2. Quem está hospedado, com a saída vencida ou não (ver cabeçalho).
  const { data: hospedadas, error: erroDasHospedadas } = await admin
    .from("hotelaria_reservas")
    .select(COLUNAS_DA_RESERVA)
    .eq("organization_id", orgId)
    .eq("status", "hospedada")
    .order("chegada", { ascending: true })
    .limit(TETO_DE_RESERVAS);
  if (erroDasHospedadas) falhou("reservas hospedadas", erroDasHospedadas);

  const reservas = new Map<string, Reserva>();
  for (const r of [...((doDia ?? []) as Reserva[]), ...((hospedadas ?? []) as Reserva[])]) {
    if (porId.has(r.propriedade_id)) reservas.set(r.id, r);
  }

  const baldes = {
    chegadasHoje: [] as Reserva[],
    hospedados: [] as Reserva[],
    saidasHoje: [] as Reserva[],
    proximos7Dias: [] as Reserva[],
    semContatoAlcancavel: [] as Reserva[],
  };
  for (const r of reservas.values()) {
    const hoje = hojeDo.get(r.propriedade_id)!;
    const aChegarOuChegou =
      r.status === "pendente" || r.status === "confirmada" || r.status === "hospedada";
    if (r.chegada === hoje && aChegarOuChegou) baldes.chegadasHoje.push(r);
    if (r.status === "hospedada") baldes.hospedados.push(r);
    if (r.saida === hoje && (r.status === "hospedada" || r.status === "finalizada"))
      baldes.saidasHoje.push(r);
    const emDias = diasEntre(hoje, r.chegada);
    if (A_CHEGAR.includes(r.status) && emDias > 0 && emDias <= 7) baldes.proximos7Dias.push(r);
    // Sem contato não há para onde mandar a confirmação nem a véspera (decisão L4).
    if (r.contact_id === null && aChegarOuChegou && r.saida >= hoje)
      baldes.semContatoAlcancavel.push(r);
  }

  // 3. Nome e conversa de cada contato que aparece no painel.
  const contatos = [
    ...new Set(
      [...reservas.values()].map((r) => r.contact_id).filter((c): c is string => c !== null),
    ),
  ];
  const nomes = new Map<string, string>();
  const conversas = new Map<string, string>();
  for (const lote of lotes(contatos)) {
    const { data: dadosDosContatos, error: erroDosContatos } = await admin
      .from("contacts")
      .select("id, name")
      .eq("organization_id", orgId)
      .in("id", lote);
    if (erroDosContatos) falhou("contatos", erroDosContatos);
    for (const c of (dadosDosContatos ?? []) as Array<{ id: string; name: string | null }>)
      nomes.set(c.id, c.name ?? "");

    const { data: dadosDasConversas, error: erroDasConversas } = await admin
      .from("conversations")
      .select("id, contact_id")
      .eq("organization_id", orgId)
      .in("contact_id", lote)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(TETO_DE_RESERVAS);
    if (erroDasConversas) falhou("conversas", erroDasConversas);
    for (const c of (dadosDasConversas ?? []) as Array<{ id: string; contact_id: string }>) {
      if (!conversas.has(c.contact_id)) conversas.set(c.contact_id, c.id);
    }
  }

  const paraALinha = (r: Reserva): LinhaDoPainel => ({
    reserva_id: r.id,
    propriedade: porId.get(r.propriedade_id)?.nome ?? "",
    hospede: r.contact_id ? (nomes.get(r.contact_id) ?? "") : "",
    external_id: r.external_id,
    contact_id: r.contact_id,
    conversa_id: r.contact_id ? (conversas.get(r.contact_id) ?? null) : null,
    quarto: r.quarto,
    chegada: r.chegada,
    saida: r.saida,
    status: r.status,
  });
  return {
    chegadasHoje: baldes.chegadasHoje.map(paraALinha),
    hospedados: baldes.hospedados.map(paraALinha),
    saidasHoje: baldes.saidasHoje.map(paraALinha),
    proximos7Dias: baldes.proximos7Dias.map(paraALinha),
    semContatoAlcancavel: baldes.semContatoAlcancavel.map(paraALinha),
    satisfacaoPorHotel: await satisfacaoPorHotel(
      admin,
      orgId,
      propriedades,
      hojeDo,
      menorHoje,
      maiorHoje,
    ),
    conexoes: propriedades.map((p) => ({
      propriedade_id: p.id,
      nome: p.nome,
      estado: estadoDaConexaoNoPainel(p),
      falhas_seguidas: Number(p.falhas_seguidas ?? 0),
      ultimo_recebimento_em: p.ultimo_recebimento_em ?? null,
    })),
  };
}

async function satisfacaoPorHotel(
  admin: SupabaseClient,
  orgId: string,
  propriedades: readonly Propriedade[],
  hojeDo: ReadonlyMap<string, string>,
  menorHoje: string,
  maiorHoje: string,
): Promise<PainelDoDia["satisfacaoPorHotel"]> {
  // PostgREST can return fewer rows than requested. Keep the dashboard cap
  // across pages and break ties by ID when stays share a departure date.
  const teto = TETO_DE_RESERVAS * 4;
  const reservas: Reserva[] = [];
  while (reservas.length < teto) {
    let consulta = admin
      .from("hotelaria_reservas")
      .select(COLUNAS_DA_RESERVA)
      .eq("organization_id", orgId)
      .eq("status", "finalizada")
      .gte("saida", dataDaAncora(menorHoje, DIAS_DA_SATISFACAO))
      .lte("saida", maiorHoje)
      .order("saida", { ascending: false })
      .order("id", { ascending: false })
      .limit(teto - reservas.length);
    const ultima = reservas.at(-1);
    if (ultima) {
      consulta = consulta.or(`saida.lt.${ultima.saida},and(saida.eq.${ultima.saida},id.lt.${ultima.id})`);
    }
    const { data, error } = await consulta;
    if (error) falhou("reservas finalizadas", error);
    if (!data?.length) break;
    reservas.push(...(data as Reserva[]));
  }

  const finalizadas = reservas.filter((r) => {
    const hoje = hojeDo.get(r.propriedade_id);
    if (!hoje || r.contact_id === null) return false;
    const passados = diasEntre(r.saida, hoje);
    return passados >= 0 && passados <= DIAS_DA_SATISFACAO;
  });

  const fusoDo = new Map(propriedades.map((p) => [p.id, p.fuso]));
  const notasDoContato = new Map<
    string,
    Array<{ id: string; nota: number; perguntado_em: string }>
  >();
  const contatos = [...new Set(finalizadas.map((r) => r.contact_id!))];
  // Uma folga de 2 dias antes: o piso exato é por hotel e por reserva, aqui embaixo.
  const piso = `${dataDaAncora(menorHoje, DIAS_DA_SATISFACAO + 2)}T00:00:00Z`;
  for (const lote of lotes(contatos)) {
    const { data: notas, error: erroDasNotas } = await admin
      .from("satisfacao_do_atendimento")
      .select("id, contact_id, nota, perguntado_em")
      .eq("organization_id", orgId)
      .eq("status", "respondida")
      .in("contact_id", lote)
      .gte("perguntado_em", piso);
    if (erroDasNotas) falhou("notas", erroDasNotas);
    for (const n of (notas ?? []) as Array<{
      id: string;
      contact_id: string;
      nota: number | null;
      perguntado_em: string;
    }>) {
      if (typeof n.nota !== "number") continue;
      const lista = notasDoContato.get(n.contact_id) ?? [];
      lista.push({ id: n.id, nota: n.nota, perguntado_em: n.perguntado_em });
      notasDoContato.set(n.contact_id, lista);
    }
  }

  const contadasPorHotel = new Map<string, Map<string, number>>();
  for (const r of finalizadas) {
    const notas = notasDoContato.get(r.contact_id!) ?? [];
    const contadas = contadasPorHotel.get(r.propriedade_id) ?? new Map<string, number>();
    for (const n of notas) {
      if (dentroDaJanela(r, n.perguntado_em, fusoDo.get(r.propriedade_id) ?? null))
        contadas.set(n.id, n.nota);
    }
    contadasPorHotel.set(r.propriedade_id, contadas);
  }

  return propriedades.map((p) => {
    const notas = [...(contadasPorHotel.get(p.id)?.values() ?? [])];
    const media =
      notas.length === 0
        ? null
        : Math.round((notas.reduce((a, b) => a + b, 0) / notas.length) * 10) / 10;
    return { propriedade_id: p.id, nome: p.nome, media, respostas: notas.length };
  });
}

/**
 * A nota é desta estadia? Com check-out registrado, a conta é no instante (até
 * 7 × 24 h depois). Sem ele, no calendário do hotel: do dia da saída prevista
 * até 7 dias depois.
 */
function dentroDaJanela(r: Reserva, perguntadoEm: string, fuso: string | null): boolean {
  const pedido = Date.parse(perguntadoEm);
  if (Number.isNaN(pedido)) return false;
  if (r.checkout_em) {
    const inicio = Date.parse(r.checkout_em);
    if (!Number.isNaN(inicio))
      return pedido >= inicio && pedido <= inicio + DIAS_DA_JANELA_DA_NOTA * DIA_MS;
  }
  const dias = diasEntre(r.saida, hojeNoFuso(new Date(pedido), fuso));
  return dias >= 0 && dias <= DIAS_DA_JANELA_DA_NOTA;
}
