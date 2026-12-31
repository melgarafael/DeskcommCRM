import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";

import { mensagensLegiveis } from "../analise/mensagens";
import type { ChaveDeMetrica } from "../contratos";
import type { Ressalva } from "../metricas/definicoes";

export const INDICADORES_DE_GRUPO = ["responderam_no_grupo", "agendaram_no_grupo", "descadastros_no_grupo"] as const satisfies readonly ChaveDeMetrica[];
export type IndicadorDeGrupo = (typeof INDICADORES_DE_GRUPO)[number];
export const ehDeGrupo = (m: ChaveDeMetrica): m is IndicadorDeGrupo => (INDICADORES_DE_GRUPO as readonly string[]).includes(m);

export interface AlvoDaAvaliacao {
  contact_id: string;
  /** Quando a mudança chegou a esta pessoa: o prazo é dela, não do lote. */
  incluido_em: string;
}
interface Fato {
  contact_id: string;
  em: string;
}
const PAGINAS = 21;

/** Quem do grupo fez, dentro do próprio prazo. `total` é quem ainda pode ser medido, nunca quem sumiu contado como "não fez". */
export async function medirGrupo(
  admin: SupabaseClient,
  orgId: string,
  indicador: IndicadorDeGrupo,
  alvos: readonly AlvoDaAvaliacao[],
  prazoMs: number,
): Promise<{ fizeram: number; total: number; ressalvas: Ressalva[] }> {
  const contatos = await buscaEmLotes<{ id: string; blocked_at: string | null }>(alvos.map((a) => a.contact_id), (lote) =>
    admin
      .from("contacts").select("id, blocked_at")
      .eq("organization_id", orgId).eq("is_personal", false).eq("is_anonymized", false).in("id", lote),
  );
  if (contatos.error) throw new Error(`grupo: ${contatos.error.message}`);
  const bloqueio = new Map(contatos.data.map((c) => [c.id, c.blocked_at]));
  const medidos = alvos.filter((a) => bloqueio.has(a.contact_id));
  if (medidos.length === 0) return { fizeram: 0, total: 0, ressalvas: ["sem_base"] };
  const inicios = medidos.map((a) => Date.parse(a.incluido_em));
  const de = new Date(Math.min(...inicios)).toISOString();
  const ate = new Date(Math.max(...inicios) + prazoMs).toISOString();

  const fatos: Fato[] = [];
  for (let i = 0; i < medidos.length; i += 100) {
    const lote = medidos.slice(i, i + 100).map((a) => a.contact_id);
    if (indicador === "responderam_no_grupo") fatos.push(...(await falas(admin, orgId, lote, de, ate)));
    else if (indicador === "agendaram_no_grupo") fatos.push(...(await marcacoes(admin, orgId, lote, de, ate)));
    else fatos.push(...lote.flatMap((id) => (bloqueio.get(id) ? [{ contact_id: id, em: bloqueio.get(id)! }] : [])));
  }
  const porContato = new Map<string, number[]>();
  for (const f of fatos) {
    const lista = porContato.get(f.contact_id);
    if (lista) lista.push(Date.parse(f.em));
    else porContato.set(f.contact_id, [Date.parse(f.em)]);
  }
  const fizeram = medidos.filter((a) => {
    const inicio = Date.parse(a.incluido_em);
    return porContato.get(a.contact_id)?.some((em) => em > inicio && em <= inicio + prazoMs);
  }).length;
  return { fizeram, total: medidos.length, ressalvas: [] };
}

async function falas(admin: SupabaseClient, orgId: string, contatos: string[], de: string, ate: string): Promise<Fato[]> {
  const conversas = await buscaEmLotes<{ id: string }>(contatos, (lote) =>
    admin.from("conversations").select("id").eq("organization_id", orgId).eq("is_group", false).in("contact_id", lote),
  );
  if (conversas.error) throw new Error(`conversas do grupo: ${conversas.error.message}`);
  const achadas: Fato[] = [];
  for (let i = 0; i < conversas.data.length; i += 100) {
    const ids = conversas.data.slice(i, i + 100).map((c) => c.id);
    achadas.push(...(await ler("respostas do grupo", (inicio, fim, contar) =>
      mensagensLegiveis(admin, orgId, "contact_id, em:sent_at", contar)
        .eq("direction", "inbound").in("conversation_id", ids).gte("sent_at", de).lte("sent_at", ate)
        .order("sent_at").order("id").range(inicio, fim).returns<Fato[]>(),
    )));
  }
  return achadas;
}

/** Remarcação e evento copiado de agenda externa não são horário novo. */
const marcacoes = (admin: SupabaseClient, orgId: string, contatos: string[], de: string, ate: string): Promise<Fato[]> =>
  ler("horários do grupo", (inicio, fim, contar) =>
    admin
      .from("calendar_appointments").select("contact_id, em:created_at", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).in("contact_id", contatos).neq("source", "google_sync").is("rescheduled_from_id", null)
      .gte("created_at", de).lte("created_at", ate)
      .order("created_at").order("id").range(inicio, fim).returns<Fato[]>(),
  );

async function ler(onde: string, pagina: Parameters<typeof lerPaginado<Fato>>[0]): Promise<Fato[]> {
  const { linhas, truncado, erro } = await lerPaginado<Fato>(pagina, PAGINAS);
  if (erro || truncado) throw new Error(`${onde}: ${erro ?? "leitura cortada"}`);
  return linhas;
}
