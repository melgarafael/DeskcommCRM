/**
 * GUARDAR O RAMAL DE UMA PESSOA — o miolo, sem HTTP, usado pela rota da própria pessoa e
 * pela do administrador. A senha é cifrada aqui (mesmo AES-GCM do tronco) e nunca volta.
 *
 * `orgId` e `userId` vêm da sessão ou de quem já conferiu a equipe; o banco confere de novo
 * pela FK do par (`voip_ramais_membro_fkey`).
 */
import { audit } from "@/lib/audit";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";
import type { QuemAtende, SalvarRamal } from "@/lib/schemas/ramais";
import type { createAdminClient } from "@/lib/supabase/admin";

export const COLUNAS_DO_RAMAL =
  "id, user_id, ramal, username, is_active, quem_atende, ai_agent_id, situacao, situacao_em, updated_at";

export interface RamalNaTela {
  id: string;
  user_id: string;
  ramal: string;
  username: string;
  is_active: boolean;
  quem_atende: QuemAtende;
  ai_agent_id: string | null;
  situacao: "pendente" | "conectado" | "recusado" | "sem_resposta" | "fora_do_crm";
  situacao_em: string | null;
  updated_at: string;
}

export type ResultadoDeGuardarRamal =
  | { ok: true; ramal: RamalNaTela }
  | { ok: false; motivo: "senha_obrigatoria" | "ramal_em_uso" | "fora_da_equipe" | "agente_invalido" | "interno"; detalhe?: string };

export async function guardarRamal(p: {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  userId: string;
  autorId: string;
  requestId: string;
  dados: SalvarRamal;
}): Promise<ResultadoDeGuardarRamal> {
  const { admin, orgId, userId, dados } = p;
  const { data: atual, error: erroDeLeitura } = await admin
    .from("voip_ramais")
    .select("id, username")
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (erroDeLeitura) return { ok: false, motivo: "interno", detalhe: erroDeLeitura.message };

  const trocouUsuario = atual !== null && atual.username !== dados.username;
  // Usuário novo com a senha antiga é a receita da senha recusada (e do IP bloqueado).
  if (!dados.password && (!atual || trocouUsuario)) return { ok: false, motivo: "senha_obrigatoria" };

  // A chave estrangeira só confere que o agente existe; que é DESTA empresa e de voz, é aqui.
  if (dados.ai_agent_id) {
    const { data: agente, error } = await admin
      .from("ai_agents")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", dados.ai_agent_id)
      .eq("channel", "voice")
      .maybeSingle();
    if (error) return { ok: false, motivo: "interno", detalhe: error.message };
    if (!agente) return { ok: false, motivo: "agente_invalido" };
  }

  const comuns = {
    ramal: dados.ramal,
    username: dados.username,
    is_active: dados.is_active,
    quem_atende: dados.quem_atende,
    ai_agent_id: dados.ai_agent_id,
    updated_by: p.autorId,
  };
  let gravacao;
  if (dados.password) {
    const cifrada = encryptKey(dados.password);
    const comSenha = {
      ...comuns,
      password_encrypted: bufToBytea(cifrada.ciphertext),
      password_iv: bufToBytea(cifrada.iv),
      password_tag: bufToBytea(cifrada.tag),
      credencial_em: new Date().toISOString(),
      situacao: "pendente",
      situacao_em: null,
    };
    gravacao = atual
      ? admin.from("voip_ramais").update(comSenha).eq("id", atual.id).eq("organization_id", orgId)
      : admin.from("voip_ramais").insert({ ...comSenha, organization_id: orgId, user_id: userId });
  } else {
    gravacao = admin.from("voip_ramais").update(comuns).eq("id", atual!.id).eq("organization_id", orgId);
  }
  const { data, error } = await gravacao.select(COLUNAS_DO_RAMAL).single();
  if (error || !data) {
    if (error?.code === "23505") return { ok: false, motivo: "ramal_em_uso" };
    if (error?.code === "23503") return { ok: false, motivo: "fora_da_equipe" };
    return { ok: false, motivo: "interno", detalhe: error?.message };
  }

  await audit({
    action: atual ? "voip_ramal.updated" : "voip_ramal.created",
    actorUserId: p.autorId,
    organizationId: orgId,
    resourceType: "voip_ramais",
    resourceId: data.id,
    requestId: p.requestId,
    metadata: { user_id: userId, ramal: dados.ramal, quem_atende: dados.quem_atende, senha_alterada: Boolean(dados.password) },
  });
  return { ok: true, ramal: data as RamalNaTela };
}
