/**
 * O link de criar senha para uma conta que nasceu sem a pessoa escolher uma.
 *
 * O e-mail foi digitado num formulário e ninguém o verificou, então o link vai à
 * caixa de entrada. Quem preencheu o formulário pode receber o mesmo link na página,
 * na hora em que a conta nasce e só nela (`access_link` em `POST /api/v1/tenants/provision`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { linkDoPrimeiroAcesso, senhaPendente } from "@/lib/auth/primeiro-acesso";
import { marcaDaSaida } from "@/lib/branding/saida";
import { sendEmail } from "@/lib/email/roteador";
import { montarEmailDeCriarSenha, type TesteDoAcesso } from "@/lib/email/templates/criar-senha";
import { env } from "@/lib/env";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

/** Nunca lança: a conta já existe, e "Esqueci minha senha" é a saída de quem não recebeu. */
export async function enviarLinkDeCriarSenha(
  admin: SupabaseClient,
  p: { organizationId: string; email: string; idioma: Idioma; teste: TesteDoAcesso },
): Promise<boolean> {
  const { organizationId, email, idioma, teste } = p;
  try {
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
    const tokenHash = data?.properties?.hashed_token;
    if (error || !tokenHash) throw new Error("link não gerado");
    const marca = await marcaDaSaida(organizationId, { semMemo: true });
    const base = (env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
    // Quem ainda não escolheu senha recebe o link que dura; o do provedor vence em uma hora.
    const link =
      data.user && senhaPendente(data.user)
        ? linkDoPrimeiroAcesso(data.user.id)
        : `${base}/auth/confirm?type=recovery&token_hash=${encodeURIComponent(tokenHash)}`;
    const r = await sendEmail({
      to: email,
      ...montarEmailDeCriarSenha({ link, marca, idioma, teste }),
      fromName: marca.nome,
      tags: [
        { name: "kind", value: "teste_gratis" },
        { name: "org", value: organizationId },
      ],
    });
    if (!r.ok) logger.error("acesso.criar_senha.email_nao_saiu", { organizationId, motivo: r.error });
    return r.ok;
  } catch (e) {
    logger.error("acesso.criar_senha.email_nao_saiu", { organizationId, motivo: e instanceof Error ? e.message : "desconhecido" });
    return false;
  }
}
