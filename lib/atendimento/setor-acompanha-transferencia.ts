/**
 * O SETOR ACOMPANHA A TRANSFERÊNCIA (modelo do Umbler Talk / App-CRM).
 *
 * Transferir a conversa para alguém que NÃO está no setor dela leva a conversa
 * para o setor dessa pessoa. Sem isso, a conversa fica com um dono que está
 * fora da fila em que ela mora: a aba Fila do setor antigo continua contando a
 * conversa, e o setor novo nunca a vê.
 *
 * A régua, nesta ordem:
 *   - conversa sem setor: nada muda (não há fila a corrigir);
 *   - destino já está no setor da conversa: nada muda;
 *   - destino sem setor nenhum: nada muda (não há para onde levar);
 *   - destino em outros setores: a conversa vai para o PRIMEIRO deles, pelo
 *     nome — a mesma escolha do App-CRM, determinística para quem lê o histórico.
 *
 * Quem grava é `definirSetorDaConversa` (origem `manual`): é uma pessoa que
 * transferiu, e a régua de auditoria e de módulo é a mesma do `PUT /sector`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** O setor para onde a conversa deve ir, ou `null` quando ela fica onde está. */
export async function setorDoDestinoDaTransferencia(
  admin: Pick<SupabaseClient, "from">,
  p: { organizationId: string; setorAtual: string | null; toUserId: string },
): Promise<string | null> {
  if (!p.setorAtual) return null;
  const { data, error } = await admin
    .from("attendant_sector_members")
    .select("sector_id, attendant_sectors(name)")
    .eq("organization_id", p.organizationId)
    .eq("user_id", p.toUserId);
  if (error || !data) return null;
  const setores = data as unknown as Array<{
    sector_id: string;
    attendant_sectors: { name: string | null } | null;
  }>;
  if (setores.length === 0) return null;
  if (setores.some((s) => s.sector_id === p.setorAtual)) return null;
  const [primeiro] = [...setores].sort((a, b) =>
    (a.attendant_sectors?.name ?? "").localeCompare(b.attendant_sectors?.name ?? "", "pt-BR"),
  );
  return primeiro?.sector_id ?? null;
}
