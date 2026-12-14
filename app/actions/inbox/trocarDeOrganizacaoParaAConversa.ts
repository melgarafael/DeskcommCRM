"use server";
import { cookies } from "next/headers";
import { z } from "zod";

import { setActiveOrg } from "@/app/actions/shell/setActiveOrg";
import { loadAuthUser } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";

/**
 * O LINK DO PUSH ABRE NA EMPRESA ERRADA (#5886).
 *
 * O cookie `active_org` é UM por sessão, e `/app/inbox?id=…` lê a conversa
 * DENTRO da organização ativa (`app/api/v1/conversations/[id]/route.ts`). Quem
 * atende duas organizações e toca no push da segunda recebia "Conversa não
 * encontrada ou fora do seu acesso" — a mensagem de quem não pode ver a
 * conversa, para alguém que pode: só estava com a OUTRA empresa selecionada.
 *
 * A resposta certa é a do seletor de organização: trocar a empresa ativa e
 * abrir a conversa. É o que esta action faz, e ela NÃO inventa uma segunda
 * régua de troca — chama `setActiveOrg`, o único caminho que já aplica vínculo
 * ativo e aceito, organização operante, dívida de MFA, acompanhamento e o
 * registro de auditoria da troca.
 *
 * ─── Quem pode trocar, e por que a resposta é SIM/NÃO ────────────────────────
 *
 * A leitura da conversa é feita com o cliente do PRÓPRIO usuário, sem filtro de
 * organização: quem responde é a RLS de `conversations`
 * (`fn_can_view_conversation`, migration 0035), a mesma que decide se a tela
 * abriria a conversa. Se a linha não volta, a conversa não é de ninguém que
 * atenda aquela pessoa — e aí não há o que trocar: a mensagem de "fora do seu
 * acesso" continua verdadeira e nada é revelado sobre a existência da conversa
 * em outra organização (a resposta é o mesmo `trocou: false`, sem nome nem id).
 *
 * A leitura também é o que impede a troca inútil: conversa da organização que
 * JÁ está ativa devolve `ja_e_a_organizacao_ativa` e não recarrega a tela.
 */
type MotivoDaTroca =
  | "id_invalido"
  | "sem_sessao"
  | "fora_do_acesso"
  | "ja_e_a_organizacao_ativa"
  | "troca_recusada"
  | "trocou";

function semTroca(motivo: Exclude<MotivoDaTroca, "trocou">): { trocou: false; motivo: MotivoDaTroca } {
  return { trocou: false, motivo };
}

export async function trocarDeOrganizacaoParaAConversa(
  conversaId: string,
): Promise<{ trocou: boolean; motivo: MotivoDaTroca }> {
  // Input externo vira uuid antes de virar consulta — mesma doutrina do `[id]`
  // das rotas: `undefined` numa coluna uuid é erro de banco (500), não "não
  // achei".
  if (!z.uuid().safeParse(conversaId).success) return semTroca("id_invalido");

  const usuario = await loadAuthUser();
  if (!usuario) return semTroca("sem_sessao");

  const db = await createClient();
  const { data, error } = await db
    .from("conversations")
    .select("organization_id")
    .eq("id", conversaId)
    .maybeSingle();
  const organizacao = (data as { organization_id?: string } | null)?.organization_id;
  if (error || !organizacao) return semTroca("fora_do_acesso");

  const store = await cookies();
  if (store.get("active_org")?.value === organizacao) return semTroca("ja_e_a_organizacao_ativa");

  const troca = await setActiveOrg(organizacao);
  // Recusa do `setActiveOrg` (vínculo revogado ou não aceito, org parada, MFA
  // em dívida, acompanhamento ativo) não vira troca: a tela continua com a
  // empresa de antes e a mensagem de acesso. O motivo que o cliente recebe é o
  // mesmo, porque o detalhe da recusa não é dele.
  if (!troca.ok) return semTroca("troca_recusada");
  return { trocou: true, motivo: "trocou" };
}
