import type { SupabaseClient } from "@supabase/supabase-js";

import { hashEmail } from "@/lib/audit";
import { contasCompartilhadas } from "@/lib/auth/conta-compartilhada";
import { marcaDaSaida } from "@/lib/branding/saida";
import { idiomaDaInstalacao, idiomaDoEmail } from "@/lib/email/idioma-do-email";
import { sendEmail } from "@/lib/email/roteador";
import { buildAvisoDeContaTrancada, buildAvisoDeDispositivoNovo } from "@/lib/email/templates/aviso-de-login";
import { env } from "@/lib/env";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { nomeDoNavegador } from "@/lib/http/nome-do-navegador";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { FUSO_PADRAO, fusoValido } from "@/lib/tempo/fusos";

export const EVENTO_LOGIN_TRANCADO = "auth.login_trancado";
export const EVENTO_PICO_DE_FALHAS = "auth.pico_de_falhas_de_login";

export type DesfechoDoEmail = "enviado" | "sem_envio_configurado" | "falhou";

export interface PessoaDoAviso {
  id: string;
  email: string;
  nome: string | null;
  locale: string | null;
}

export async function lerPessoa(admin: SupabaseClient, userId: string): Promise<PessoaDoAviso | null> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error && error.status !== 404) throw new Error(`leitura da conta falhou: ${error.message}`);
  if (!data?.user?.email) return null;
  const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
  const nome = typeof meta.full_name === "string" ? meta.full_name.trim() : "";
  return {
    id: userId,
    email: data.user.email,
    nome: nome && !nome.includes("@") ? nome : null,
    locale: typeof meta.locale === "string" ? meta.locale : null,
  };
}

export async function contaSegueTrancada(admin: SupabaseClient, email: string): Promise<boolean> {
  const { data, error } = await admin
    .from("auth_falhas_de_login")
    .select("email_hash")
    .eq("email_hash", hashEmail(email))
    .not("trancada_em", "is", null)
    .maybeSingle();
  if (error) throw new Error(`leitura da trava falhou: ${error.message}`);
  return data !== null;
}

export function nomeNoAviso(pessoa: PessoaDoAviso, idioma: Idioma): string {
  return pessoa.nome ?? traduzir("uma pessoa da equipe", idioma);
}

export async function avisarContaTrancadaNaCentral(
  admin: SupabaseClient,
  row: EventRow,
  pessoa: PessoaDoAviso,
): Promise<number> {
  const orgId = row.organization_id;
  const { data: vinculo, error } = await admin
    .from("user_organizations")
    .select("id")
    .eq("organization_id", orgId)
    .eq("user_id", pessoa.id)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw new Error(`leitura do vínculo falhou: ${error.message}`);
  if (!vinculo) return 0;
  const compartilhada = (await contasCompartilhadas(admin, orgId, [pessoa.id])).has(pessoa.id);
  const idioma = await idiomaDoAviso(admin, orgId);
  return abrirParaAdministradores(admin, orgId, {
    kind: "conta_de_login_trancada",
    severity: "warn",
    title: preencher(traduzir("O login de {nome} foi trancado", idioma), { nome: nomeNoAviso(pessoa, idioma) }),
    body: traduzir(
      compartilhada
        ? "Foram 20 senhas erradas em 24 horas. Confirme com a pessoa se era ela tentando entrar. Para liberar, ela redefine a senha pelo e-mail ou o administrador da instalação destranca."
        : "Foram 20 senhas erradas em 24 horas. Confirme com a pessoa se era ela tentando entrar. Para liberar, ela redefine a senha pelo e-mail ou você destranca em Equipe.",
      idioma,
    ),
    ref_kind: "team_member",
    ref_id: (vinculo as { id: string }).id,
  });
}

export async function avisarPicoNaCentral(admin: SupabaseClient, row: EventRow): Promise<number> {
  const idioma = await idiomaDoAviso(admin, row.organization_id);
  return abrirParaAdministradores(admin, row.organization_id, {
    kind: "pico_de_falhas_de_login",
    severity: "critical",
    title: traduzir("Muitas senhas erradas em contas diferentes da equipe", idioma),
    body: preencher(
      traduzir(
        "Foram {falhas} senhas erradas em 10 minutos, em {contas} contas. Pode ser alguém tentando adivinhar senhas. Confira os últimos acessos em Segurança e peça a verificação em duas etapas à equipe.",
        idioma,
      ),
      numerosDoPico(row),
    ),
    ref_kind: null,
    ref_id: null,
  });
}

export function numerosDoPico(row: EventRow): { falhas: number; contas: number } {
  return { falhas: Number(row.payload.falhas) || 0, contas: Number(row.payload.contas) || 0 };
}

interface ItemDeAviso {
  kind: "conta_de_login_trancada" | "pico_de_falhas_de_login";
  severity: "warn" | "critical";
  title: string;
  body: string;
  ref_kind: string | null;
  ref_id: string | null;
}

async function abrirParaAdministradores(admin: SupabaseClient, orgId: string, item: ItemDeAviso): Promise<number> {
  const { data: administradores, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("role", "admin")
    .is("revoked_at", null);
  if (error) throw new Error(`leitura dos administradores falhou: ${error.message}`);

  let consulta = admin
    .from("agent_inbox_items")
    .select("para_user_id")
    .eq("organization_id", orgId)
    .eq("kind", item.kind)
    .eq("status", "open");
  if (item.ref_id) consulta = consulta.eq("ref_id", item.ref_id);
  const { data: abertos, error: erroDosAbertos } = await consulta;
  if (erroDosAbertos) throw new Error(`leitura dos avisos abertos falhou: ${erroDosAbertos.message}`);

  const jaTem = new Set((abertos ?? []).map((a) => a.para_user_id as string | null));
  const linhas = (administradores ?? [])
    .map((a) => a.user_id as string)
    .filter((id) => !jaTem.has(id))
    .map((id) => ({ organization_id: orgId, para_user_id: id, status: "open", ...item }));
  if (linhas.length === 0) return 0;
  const { error: erroAoAbrir } = await admin.from("agent_inbox_items").insert(linhas);
  if (erroAoAbrir) throw new Error(`abertura do aviso falhou: ${erroAoAbrir.message}`);
  return linhas.length;
}

export async function avisarDonoDaContaTrancada(
  admin: SupabaseClient,
  pessoa: PessoaDoAviso,
  orgId: string,
): Promise<DesfechoDoEmail | "ja_avisado"> {
  const { data, error } = await admin
    .from("auth_falhas_de_login")
    .update({ dono_avisado_em: new Date().toISOString() })
    .eq("email_hash", hashEmail(pessoa.email))
    .not("trancada_em", "is", null)
    .is("dono_avisado_em", null)
    .select("trancada_em");
  if (error) throw new Error(`reserva do aviso ao dono falhou: ${error.message}`);
  const trancadaEm = (data?.[0] as { trancada_em: string } | undefined)?.trancada_em;
  if (!trancadaEm) return "ja_avisado";
  return enviarAviso(admin, pessoa, orgId, new Date(trancadaEm), buildAvisoDeContaTrancada);
}

export async function avisarDispositivoNovo(
  admin: SupabaseClient,
  userId: string,
  acesso: { ip: string | null; userAgent: string | null; quando: Date },
): Promise<DesfechoDoEmail> {
  const pessoa = await lerPessoa(admin, userId);
  if (!pessoa) return "falhou";
  const { data } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  const orgId = (data as { organization_id: string } | null)?.organization_id ?? null;
  return enviarAviso(admin, pessoa, orgId, acesso.quando, (base) =>
    buildAvisoDeDispositivoNovo({ ...base, navegador: nomeDoNavegador(acesso.userAgent), ip: acesso.ip }),
  );
}

async function enviarAviso(
  admin: SupabaseClient,
  pessoa: PessoaDoAviso,
  orgId: string | null,
  quando: Date,
  montar: (base: Parameters<typeof buildAvisoDeContaTrancada>[0]) => ReturnType<typeof buildAvisoDeContaTrancada>,
): Promise<DesfechoDoEmail> {
  try {
    const { data } = orgId
      ? await admin.from("organizations").select("locale, timezone").eq("id", orgId).maybeSingle()
      : { data: null };
    const org = data as { locale: string | null; timezone: string | null } | null;
    const idioma = idiomaDoEmail({
      destinatario: pessoa.locale,
      organizacao: org?.locale,
      instalacao: idiomaDaInstalacao(),
    });
    const timeZone = org?.timezone && fusoValido(org.timezone) ? org.timezone : FUSO_PADRAO;
    const marca = await marcaDaSaida(orgId);
    const corpo = montar({
      marca,
      idioma,
      data: new Intl.DateTimeFormat(tagDeIdioma(idioma), { dateStyle: "short", timeStyle: "short", timeZone }).format(quando),
      linkDeRedefinir: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/login/forgot`,
    });
    const envio = await sendEmail({ to: pessoa.email, fromName: marca.nome, ...corpo });
    if (envio.ok) return "enviado";
    if (envio.error === "not_configured") return "sem_envio_configurado";
    logger.warn("aviso_de_login_nao_enviado", { userId: pessoa.id, erro: envio.error });
    return "falhou";
  } catch (e) {
    logger.warn("aviso_de_login_nao_enviado", {
      userId: pessoa.id,
      erro: e instanceof Error ? e.message : String(e),
    });
    return "falhou";
  }
}
