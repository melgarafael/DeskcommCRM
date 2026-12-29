import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { ensureTenantForUser } from "@/lib/auth/provision";
import { decidirConviteDoSignup } from "@/lib/auth/convite-no-signup";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { aplicarConvite } from "@/lib/auth/aplicar-convite";
import { abrirPrimeiroAcesso, TIPO_DO_PRIMEIRO_ACESSO } from "@/lib/auth/primeiro-acesso";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { marcaDaSaida } from "@/lib/branding/saida";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";

/**
 * GET /auth/confirm — troca o token do e-mail por uma sessão.
 *
 * É o destino único dos links de e-mail do GoTrue: confirmação de signup E
 * redefinição de senha. Dois formatos de link chegam aqui, dependendo de como
 * o projeto Supabase está configurado:
 *
 * - `token_hash` + `type`: template de e-mail customizado (supabase/templates/,
 *   subidos por `hostgator-setup-kit/marca-emails.sh`) linkando direto pro app.
 *   NÃO exige SMTP customizado — a versão anterior deste comentário afirmava
 *   que sim ("sem isso o Supabase não deixa editar o corpo do e-mail") e isso
 *   foi MEDIDO como falso em 2026-08-14: `GET /v1/projects/{ref}/config/auth`
 *   do projeto de produção devolve `smtp_host: null` COM os templates
 *   customizados gravados, e um `PATCH` de `mailer_templates_*` num projeto
 *   sem SMTP responde 200 e persiste byte a byte (conferido relendo com GET).
 *   O que exige SMTP próprio é o VOLUME de envio, não o corpo do e-mail.
 * - `code` (PKCE): template PADRÃO do Supabase (o de quem nunca configurou os
 *   templates — caso mais comum em instalação fresca). O e-mail linka pro
 *   `/auth/v1/verify` do próprio GoTrue, que valida e SÓ ENTÃO redireciona pra
 *   cá com o code; não inclui `type`, por isso requestPasswordReset.ts e
 *   signUp.ts anexam `?type=` no redirectTo/emailRedirectTo — é o único jeito
 *   desse dado sobreviver ao hop pelo GoTrue nesse formato.
 *
 *   ⚠️ O formato `code` NÃO FECHA nesta instalação, e o motivo é estrutural.
 *   `@supabase/ssr` força `flowType: "pkce"` (createServerClient.js:33) e grava
 *   o verificador num cookie (`<storageKey>-code-verifier`, cookies.js:18) com
 *   as MESMAS `cookieOptions` da sessão (cookies.js:227,232) — isto é, com o
 *   `sameSite: "strict"` de `lib/supabase/server.ts:35`. Clique de link vindo
 *   de webmail é navegação CROSS-SITE: o navegador não manda cookie Strict, o
 *   verificador não chega, e `exchangeCodeForSession` falha. O formato
 *   `token_hash` não depende de cookie nenhum.
 *
 *   (O que NÃO está medido: um cliente de e-mail nativo abre o link sem
 *   iniciador, e nesse caso o navegador PODE mandar o cookie Strict. Por isso a
 *   mensagem da tela aponta a configuração como conserto, e não promete que
 *   "abrir noutro lugar" funciona.)
 *
 *   É por isso que a recusa dos dois ramos não pode ter a mesma mensagem:
 *   "link inválido ou expirado" manda o operador caçar TTL e relógio quando o
 *   problema é que os templates nunca foram configurados.
 *
 * - type=signup  → provisiona o tenant (org + membership admin) e entra no
 *                  onboarding. Provisionamento é idempotente (link clicado 2x).
 * - type=recovery → sessão de recovery estabelecida; segue para /login/reset
 *                  onde o usuário define a senha nova.
 *
 * Fluxo canônico do @supabase/ssr: verifyOtp/exchangeCodeForSession grava os
 * cookies de sessão via cookies() do next/headers; o Next anexa os Set-Cookie
 * ao redirect retornado.
 *
 * ── ABRIR O LINK NÃO GASTA O TOKEN ──────────────────────────────────────────
 *
 * O `token_hash` é de uso único, e quem abre o link primeiro fica com ele.
 * Medido numa instalação real em 2026-10-03, nos logs do Supabase Auth: ~12 s
 * depois de cada e-mail de recuperação para um endereço Hotmail, um `verify`
 * com 200 consumia o token — o verificador de links da Microsoft visitando o
 * link na entrega — e o clique de verdade caía em `One-time token not found`.
 * O mesmo vale para convite e confirmação de cadastro, e para qualquer filtro
 * corporativo que pré-visite links (Safe Links, gateways de e-mail, antivírus).
 *
 * Por isso o GET com `token_hash` NÃO chama o provedor: leva a
 * `/login/continuar`, que mostra um botão. Quem gasta o token é o POST desse
 * botão — verificador automático segue link, não aperta botão de formulário.
 * O formato `code` segue no GET como antes, e esta proteção NÃO o alcança: no
 * template padrão o link do e-mail aponta para o `/auth/v1/verify` do GoTrue,
 * que gasta o OTP lá, antes de redirecionar para cá com o `code` — um
 * verificador que abra esse link gasta o OTP fora do nosso alcance (não
 * medido; é a leitura do caminho descrito no início deste comentário). O
 * conserto para esse formato é o mesmo de sempre: subir os templates
 * customizados (`hostgator-setup-kit/marca-emails.sh`), que trocam o link pelo
 * `token_hash` e caem na proteção acima.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const tokenHash = url.searchParams.get("token_hash");
  const code = url.searchParams.get("code");
  const type = url.searchParams.get("type");

  if (tokenHash && type) {
    const continuar = new URL("/login/continuar", env.NEXT_PUBLIC_APP_URL);
    continuar.searchParams.set("type", type);
    continuar.searchParams.set("token_hash", tokenHash);
    return NextResponse.redirect(continuar);
  }

  return confirmar({ tokenHash: null, code, type: type as EmailOtpType | null, request, status: 307, pelaPonte: true });
}

/** O botão "Continuar" de `/login/continuar` — o único caminho que gasta o `token_hash`. */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const campo = (nome: string) => {
    const valor = form?.get(nome);
    return typeof valor === "string" && valor.length > 0 ? valor : null;
  };
  let tokenHash = campo("token_hash");
  let type = campo("type") as EmailOtpType | null;
  // O link do primeiro acesso é nosso (`lib/auth/primeiro-acesso.ts`): aqui ele vira
  // o de uso único do provedor, e o resto do caminho é o da recuperação de senha.
  if (campo("type") === TIPO_DO_PRIMEIRO_ACESSO) {
    const acesso = await abrirPrimeiroAcesso(createAdminClient(), tokenHash);
    if (acesso.tipo !== "abrir") {
      const destino = acesso.tipo === "ja_tem_senha" ? "/login" : "/login?error=link_invalido";
      return NextResponse.redirect(new URL(destino, env.NEXT_PUBLIC_APP_URL), 303);
    }
    tokenHash = acesso.tokenHash;
    type = "recovery";
  }
  // 303 e não 307: o 307 repetiria o POST no destino (`/login/reset`, `/app`…).
  return confirmar({
    tokenHash,
    code: null,
    type,
    request,
    status: 303,
    // O POST vem do formulário de `/login/continuar`, isto é, de um documento
    // NOSSO: a cadeia de navegação já é same-site e o cookie Strict viaja no
    // 303. A ponte é só de quem chega de fora (o GET com `code`, abaixo).
    pelaPonte: false,
  });
}

async function confirmar({
  tokenHash,
  code,
  type,
  request,
  status,
  pelaPonte,
}: {
  tokenHash: string | null;
  code: string | null;
  type: EmailOtpType | null;
  request: NextRequest;
  status: 303 | 307;
  /** `true` = esta volta chegou por navegação vinda de OUTRO site (issue #4335). */
  pelaPonte: boolean;
}) {
  const requestId = request.headers.get("x-request-id");

  // NUNCA usar url.origin aqui: é derivado do header Host, que o proxy/container
  // pode entregar como o bind interno (ex.: 0.0.0.0:3000) em vez do domínio
  // público — o link de recovery quebra silenciosamente para o usuário final.
  const redirectTo = (path: string) => NextResponse.redirect(new URL(path, env.NEXT_PUBLIC_APP_URL), status);

  // ─── A VOLTA DE FORA NÃO SAI POR 3xx PARA TELA QUE EXIGE SESSÃO (#4335) ────
  //
  // O GET com `code` é o formato do template PADRÃO do Supabase: o e-mail linka
  // o `/auth/v1/verify` do GoTrue, que valida e SÓ ENTÃO manda o navegador para
  // cá. Essa cadeia começou num clique em cliente de e-mail — outro site —, e o
  // cookie de sessão do produto é `sameSite: "strict"`: ele não viaja numa
  // navegação com initiator cross-site. Um 302 daqui para `/app`,
  // `/onboarding/welcome`, `/get-started` ou `/login/reset` continuaria a MESMA
  // cadeia, o `proxy.ts` não enxergaria usuário e mandaria a pessoa para
  // `/login` — com a sessão já criada. É a classe da #1646, e a mesma correção:
  // um documento same-origin (a ponte) cujo `location.replace` é disparado por
  // um documento nosso, onde o cookie Strict volta a viajar.
  //
  // O 3xx permanece onde é legítimo: nas telas PÚBLICAS (`/login` e o aceite de
  // convite), e no POST de `/login/continuar`, que parte de um documento nosso.
  const paraTelaAutenticada = async (path: string) => {
    const marca = await marcaDaSaida(null);
    return respostaDePonte(path, marca.nome, "Voltando para o sistema…");
  };
  const sair = async (path: string) => (pelaPonte ? paraTelaAutenticada(path) : redirectTo(path));

  if (!(tokenHash && type) && !code) {
    return redirectTo("/login?error=link_invalido");
  }

  // Qual dos dois formatos chegou é um FATO observável, não inferência: o
  // `code` só existe no link que o template PADRÃO do Supabase monta. Guardar
  // isso antes da chamada é o que permite explicar a recusa depois.
  const viaTokenHash = Boolean(tokenHash && type);

  const supabase = await createClient();
  const { data, error } =
    tokenHash && type
      ? await supabase.auth.verifyOtp({ type, token_hash: tokenHash })
      : await supabase.auth.exchangeCodeForSession(code as string);

  // CLICAR DUAS VEZES NO MESMO LINK não é motivo para expulsar ninguém.
  // O token é de uso único: o segundo clique cai aqui com "Email link is
  // invalid or has expired" — e a pessoa está logada, porque o PRIMEIRO clique
  // firmou a sessão. Medido em 2026-09-10, no rig e numa instalação real:
  // `@supabase/ssr` NÃO apaga o cookie de sessão quando o `verifyOtp` falha
  // (o cookie continua na jar e o `getUser()` seguinte devolve o usuário).
  // Mandar essa pessoa para `/login?error=link_invalido` era, medido, o que
  // fazia dois convidados reais reentrarem pela senha e perderem o fio do
  // convite — terminando dentro do CRM sem organização e sem menu.
  let usuario = data?.user ?? null;
  let sessaoPreservada = false;
  if (error || !usuario) {
    const { data: jaAutenticado } = await supabase.auth.getUser();
    if (jaAutenticado.user) {
      usuario = jaAutenticado.user;
      sessaoPreservada = true;
    }
  }

  if (!usuario) {
    await audit({
      action: "auth.email_link_rejected",
      // `formato` é o campo que faltava: sem ele os dois modos de falha
      // chegavam ao audit log indistinguíveis, e a triagem de "o link não
      // funciona" começava do zero toda vez.
      metadata: { type, formato: viaTokenHash ? "token_hash" : "code", reason: error?.message ?? "no_user" },
      requestId,
    });
    // Dois códigos porque são duas causas e dois consertos. `link_invalido`
    // continua sendo "peça outro link". `template_padrao` diz o que a tela
    // antes escondia: o link veio do modelo padrão, pedir outro não adianta, e
    // o conserto é configurar os templates (hostgator-setup-kit/marca-emails.sh).
    return redirectTo(viaTokenHash ? "/login?error=link_invalido" : "/login?error=template_padrao");
  }

  // Entrar de novo é o jeito que a pessoa tem de "atualizar" o que vê. O cache
  // curto de autorização só é derrubado por quem escreve PELO APP; vínculo
  // gravado por fora (seed, worker, SQL) esperaria o TTL. Um MISS por login.
  invalidarUsuario(usuario.id);

  if (sessaoPreservada) {
    // O link falhou — isso continua sendo fato e continua auditado. O que muda
    // é o desfecho: seguimos com a sessão que já existia, e o `formato` mais o
    // `sessao_preservada` deixam a triagem distinguir este caso do outro sem
    // adivinhar.
    await audit({
      action: "auth.email_link_rejected",
      actorUserId: usuario.id,
      metadata: {
        type,
        formato: viaTokenHash ? "token_hash" : "code",
        reason: error?.message ?? "no_user",
        sessao_preservada: true,
      },
      requestId,
    });
  }

  if (type === "recovery") {
    return await sair("/login/reset");
  }

  // Foi convidado? Então NÃO ganha organização própria. Sem esta bifurcação,
  // quem clica no link do convite sem ter conta cria uma, cai aqui sem vínculo
  // nenhum, e `ensureTenantForUser` faz o que faria com qualquer visitante:
  // abre uma empresa e o torna admin dela. A pessoa fica com uma organização
  // fantasma, um wizard que não é dela e o gate de MFA de administrador.
  const decisao = decidirConviteDoSignup(usuario);

  if (decisao.tipo === "recusar") {
    // Falha FECHADA: havia convite e ele não vale (expirado ou de outra pessoa).
    // Provisionar aqui seria devolver o defeito com um conserto por cima.
    await audit({
      action: "auth.signup_provision_recusado",
      actorUserId: usuario.id,
      metadata: { motivo: decisao.motivo },
      requestId,
    });
    return redirectTo("/login?error=convite_invalido");
  }

  if (decisao.tipo === "convite") {
    // TERMINAR O SERVIÇO. Aqui já se sabe tudo o que o botão "Aceitar convite"
    // exigia — e com garantia mais forte: o token verificou (via
    // `decidirConviteDoSignup`) e o e-mail do convite bate com o que o PROVEDOR
    // DE AUTH acabou de confirmar, não com o que a sessão diz.
    //
    // Daqui saía um redirect para uma tela com um botão. Medido em duas
    // tentativas reais de um mesmo convidado: ninguém chegava a apertá-lo — na
    // primeira o segundo clique no e-mail derrubou o fluxo, na segunda a tela
    // veio pedindo login — e a pessoa terminava autenticada, sem organização e
    // sem menu, porque o VÍNCULO é o que dá as duas coisas.
    const aceite = await aplicarConvite({
      userId: usuario.id,
      payload: decisao.payload,
      requestId,
    });
    if (aceite.ok) return await sair("/app");

    // Convite revogado, ou banco fora: a tela de aceite continua existindo e
    // sabe explicar cada caso. Degradar para ela preserva exatamente o
    // comportamento anterior, em vez de deixar a pessoa sem saída.
    return redirectTo(`/team/accept-invite/${decisao.token}`);
  }

  // A TRAVA QUE MAIS IMPORTA. Aqui é onde a organização nasce, e este ponto
  // pega inclusive a conta que nasceu FORA da tela de cadastro — por uma chamada
  // direta à server action, ou por uma conta criada pela admin API do GoTrue.
  // Sem ele, fechar o cadastro seria decoração: bastaria pular a tela.
  //
  // Depois de `decidirConviteDoSignup`, de propósito: quem tem convite válido já
  // saiu acima, então esta guarda só alcança quem chegou sem convite nenhum.
  const modo = await modoDeCadastro();
  if (modo === "so_convite") {
    await audit({
      action: "auth.signup_provision_recusado",
      actorUserId: usuario.id,
      metadata: { motivo: "somente_convite" },
      requestId,
    });
    return redirectTo("/login?error=cadastro_por_convite");
  }

  // COM APROVAÇÃO (migration 0383): a empresa NÃO nasce aqui. O pedido é
  // enviado em `/get-started`, que é onde já chega quem ficou sem empresa por
  // qualquer outro caminho — uma porta só, e a trava mora na action dela
  // (`recoverOrganization`), não nesta rota.
  if (modo === "com_aprovacao") return await sair("/get-started");

  try {
    // O idioma e o fuso de quem se cadastrou já vêm no `user_metadata` (gravados
    // pelo `signUp`); o `Accept-Language` deste clique é a pista de reserva para
    // contas criadas antes de o cadastro guardá-los.
    await ensureTenantForUser(usuario, {
      pistas: { acceptLanguage: request.headers.get("accept-language") },
    });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (reason.includes("acesso_revogado")) {
      await audit({
        action: "auth.signup_provision_recusado",
        actorUserId: usuario.id,
        metadata: { motivo: "acesso_revogado" },
        requestId,
      });
      return redirectTo("/login?error=acesso_revogado");
    }
    await audit({
      action: "auth.signup_provision_failed",
      actorUserId: usuario.id,
      metadata: { reason },
      requestId,
    });
    // A sessão JÁ está firmada (o `verifyOtp`/`exchangeCodeForSession` acima
    // passou). Mandar para `/login` deixava a pessoa logada e sem organização,
    // sem nenhum caminho de volta — ver `app/actions/auth/recoverOrganization.ts`.
    return await sair("/get-started");
  }

  void audit({
    action: "auth.signup_confirmed",
    actorUserId: usuario.id,
    metadata: {},
    requestId,
  });

  return await sair("/onboarding/welcome");
}
