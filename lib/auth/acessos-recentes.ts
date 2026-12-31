import type { SupabaseClient } from "@supabase/supabase-js";

import type { AuditAction } from "@/lib/audit/actions";
import { hashEmail } from "@/lib/audit";
import { nomeDoNavegador } from "@/lib/http/nome-do-navegador";

export const DIAS_DOS_ACESSOS = 30;
export const LIMITE_DOS_ACESSOS = 30;

const DA_PESSOA = [
  "auth.login_success",
  "auth.mfa_success",
  "auth.mfa_failed",
  "auth.login_dispositivo_novo",
] as const satisfies readonly AuditAction[];

const DO_EMAIL = [
  "auth.login_failed",
  "auth.login_bloqueio_5min",
  "auth.login_bloqueio_30min",
  "auth.login_bloqueio_ate_redefinir",
] as const satisfies readonly AuditAction[];

export type AcaoDeAcesso = (typeof DA_PESSOA)[number] | (typeof DO_EMAIL)[number];

export interface AcessoRecente {
  id: string;
  action: AcaoDeAcesso;
  created_at: string;
  ip: string | null;
  browser: string | null;
  user_agent: string | null;
}

interface LinhaDaAuditoria {
  id: string;
  action: AcaoDeAcesso;
  created_at: string;
  actor_ip: string | null;
  actor_user_agent: string | null;
}

export async function acessosRecentes(
  admin: SupabaseClient,
  pessoa: { userId: string; email: string | null; desde: string },
): Promise<AcessoRecente[]> {
  const inicio = new Date(Math.max(Date.parse(pessoa.desde), Date.now() - DIAS_DOS_ACESSOS * 86_400_000)).toISOString();
  const consulta = (acoes: readonly string[]) =>
    admin
      .from("api_audit_log")
      .select("id, action, created_at, actor_ip, actor_user_agent")
      .in("action", [...acoes])
      .gte("created_at", inicio)
      .order("created_at", { ascending: false })
      .limit(LIMITE_DOS_ACESSOS);

  const respostas = await Promise.all([
    consulta(DA_PESSOA).eq("actor_user_id", pessoa.userId),
    ...(pessoa.email ? [consulta(DO_EMAIL).eq("metadata->>email_hash", hashEmail(pessoa.email))] : []),
  ]);
  const erro = respostas.find((r) => r.error)?.error;
  if (erro) throw new Error(erro.message);

  return respostas
    .flatMap((r) => (r.data ?? []) as unknown as LinhaDaAuditoria[])
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, LIMITE_DOS_ACESSOS)
    .map((l) => ({
      id: l.id,
      action: l.action,
      created_at: l.created_at,
      ip: l.actor_ip,
      browser: nomeDoNavegador(l.actor_user_agent),
      user_agent: l.actor_user_agent,
    }));
}
