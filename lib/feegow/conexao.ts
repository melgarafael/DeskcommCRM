import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { randomId } from "@/lib/random-id";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { agendaSalvaSchema, clienteFeegow, type AgendaSalva } from "./cliente";

export const bancoFeegow = (): SupabaseClient => createAdminClient();
export const feegowLigado = () => moduloLigado(createAdminClient(), "feegow");

export async function carregarConexao(orgId: string, db = bancoFeegow()) {
  const { data, error } = await db
    .from("feegow_conexoes")
    .select("id,agenda,segredo_cifrado,agente_pode_agendar")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    id: String(data.id),
    agenda: agendaSalvaSchema.parse(data.agenda),
    segredo: String(data.segredo_cifrado),
    podeAgendar: data.agente_pode_agendar === true,
  };
}

export async function salvarConexao(
  orgId: string,
  preferencias: Pick<
    AgendaSalva,
    | "unidade_id"
    | "fuso"
    | "agente_pode_consultar"
    | "operacoes_catalogo"
    | "agenda_principal"
    | "agente_profissional_id"
  >,
  token: string | undefined,
  podeAgendar: boolean,
) {
  const db = bancoFeegow();
  const atual = await carregarConexao(orgId, db);
  if (preferencias.agenda_principal && (!atual || token)) {
    throw new Error("Salve a credencial antes de ativar a agenda principal.");
  }
  const segredo = token ? await encryptWebhookSecret(db, token) : atual?.segredo;
  if (!segredo) throw new Error("Credencial indisponível");
  const api = token ? clienteFeegow(token) : await apiDaConexao(db, segredo);
  const unidades = await api.unidades();
  if (!unidades.some((unidade) => unidade.id === preferencias.unidade_id)) {
    throw new Error("A unidade não pertence à conexão Feegow");
  }
  const mesmaUnidade = Boolean(!token && atual?.agenda.unidade_id === preferencias.unidade_id);
  const profissional = preferencias.agente_profissional_id;
  if (podeAgendar && profissional === undefined)
    throw new Error("Escolha o profissional do agente.");
  if (profissional !== undefined) {
    const disponiveis = await api.catalogo("profissionais", {
      unidade_id: preferencias.unidade_id,
    });
    if (!disponiveis.some((item) => Number(item.id) === profissional))
      throw new Error("O profissional não pertence à unidade Feegow.");
  }
  const agenda = {
    ...(mesmaUnidade ? atual?.agenda : {}),
    ...preferencias,
    agente_profissional_id: profissional,
  };
  if (!token && atual) {
    const { data, error } = await db
      .from("feegow_conexoes")
      .update({
        agenda,
        agente_pode_agendar: podeAgendar,
        ...((!mesmaUnidade || atual.agenda.agente_profissional_id !== profissional) && {
          id: randomId(),
        }),
      })
      .eq("organization_id", orgId)
      .eq("id", atual.id)
      .select("id")
      .maybeSingle();
    if (error || !data) throw new Error("A conexão mudou durante a edição");
    return;
  }
  const { error } = await db.from("feegow_conexoes").upsert(
    {
      organization_id: orgId,
      id: randomId(),
      agenda,
      segredo_cifrado: segredo,
      agente_pode_agendar: podeAgendar,
    },
    { onConflict: "organization_id" },
  );
  if (error) throw error;
}

export async function apiDaConexao(db: SupabaseClient, segredo: string) {
  const token = await decryptWebhookSecret(db, segredo);
  if (!token) throw new Error("Credencial indisponível");
  return clienteFeegow(token);
}
