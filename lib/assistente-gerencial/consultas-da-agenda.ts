import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { horariosLivresDaOrg, MAXIMO_DE_DIAS } from "@/lib/agenda/consulta";
import { configDaEspera } from "@/lib/agenda/encaixe-supabase";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

type DB = SupabaseClient<Database>;

export const periodoDaAgenda = z.strictObject({
  nome: z.string().trim().min(1).max(160),
  de: z.iso.datetime({ offset: true }),
  ate: z.iso.datetime({ offset: true }),
});

export async function consultarHorarios(
  db: DB,
  org: string,
  entrada: z.infer<typeof periodoDaAgenda>,
) {
  const de = new Date(entrada.de);
  const ate = new Date(entrada.ate);
  const intervalo = ate.getTime() - de.getTime();
  if (!(intervalo > 0 && intervalo <= MAXIMO_DE_DIAS * 86_400_000))
    return { estado: "periodo_invalido", maximo_dias: MAXIMO_DE_DIAS };
  const { data, error } = await db
    .from("calendar_event_types")
    .select("id")
    .eq("organization_id", org)
    .eq("name", entrada.nome)
    .limit(2);
  if (error) return { estado: "indisponivel" };
  if (!data?.length) return { estado: "nao_encontrado" };
  if (data.length > 1) return { estado: "nome_ambiguo" };
  const r = await horariosLivresDaOrg(db, org, {
    eventTypeId: data[0]!.id,
    de,
    ate,
    agora: new Date(),
  });
  if (!r.ok) return { estado: r.codigo === "erro_interno" ? "indisponivel" : r.codigo };
  const incompleta =
    r.agendaExternaNuncaLida || r.googleCoberturaParcial || r.fontesDefasadas.length > 0;
  return {
    estado: incompleta ? "cobertura_incompleta" : "verificado",
    fuso_da_regra: r.fusoDaRegra,
    fuso_suposto: r.fusoSuposto,
    tem_jornada_semanal_publicada: r.publicouHorarios,
    total_no_periodo: incompleta ? null : r.slots.length,
    primeiros_horarios: incompleta
      ? []
      : r.slots
          .slice(0, 5)
          .map((s) => ({ inicio: s.inicio.toISOString(), fim: s.fim.toISOString() })),
  };
}

export async function consultarEspera(db: SupabaseClient, org: string) {
  if (!(await moduloLigado(createAdminClient(), "lista_de_espera", org)))
    return { estado: "modulo_indisponivel" };
  const contar = (status: "waiting" | "offered") =>
    db
      .from("calendar_waitlist")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org)
      .eq("status", status)
      .is("fora_da_fila_em", null);
  const [config, aguardando, ofertas] = await Promise.all([
    configDaEspera(db, org),
    contar("waiting"),
    contar("offered"),
  ]);
  if (aguardando.error || ofertas.error || aguardando.count === null || ofertas.count === null)
    return { estado: "indisponivel" };
  return {
    estado: "verificado",
    configuracao_ativa: !!config,
    aguardando: aguardando.count,
    com_oferta: ofertas.count,
  };
}

export async function consultarAvisos(db: DB, org: string) {
  const [config, ultima] = await Promise.all([
    db
      .from("config_aviso_de_agendamento")
      .select("ligado,lembrar_antes,resumo_so_com_agendamento")
      .eq("organization_id", org)
      .maybeSingle(),
    db
      .from("entregas_de_aviso_de_agendamento")
      .select("status,created_at")
      .eq("organization_id", org)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (config.error || ultima.error) return { estado: "indisponivel" };
  return {
    estado: "verificado",
    avisos_ligados: config.data?.ligado === true,
    configuracao: config.data,
    ultima_entrega_registrada: ultima.data,
  };
}
