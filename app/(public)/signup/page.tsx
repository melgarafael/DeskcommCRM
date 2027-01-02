import Link from "next/link";
import { Suspense } from "react";

import { EntrarComGoogle } from "@/components/auth/EntrarComGoogle";
import { SeOGoogleNaoEstiverDesligado } from "@/components/auth/SeOGoogleNaoEstiverDesligado";
import { SignupForm } from "@/components/auth/SignupForm";
import { Button } from "@/components/ui/button";
import { marcaDaSaida } from "@/lib/branding/saida";
import { verifyInviteToken } from "@/lib/auth/invite-token";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { createClient } from "@/lib/supabase/server";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerCadastroNaTela, planoInicialDoSeletor, planosNaMoedaDoLink } from "@/lib/cobranca/cadastro";
import { compraDiretaDisponivel } from "@/lib/cobranca/compra-direta";
import { selecionarPlanoDoLink } from "@/lib/cobranca/selecao-do-link";
import { tituloDaTelaPublica } from "@/lib/i18n/titulo-da-tela-publica";

// A aba no idioma do visitante, como o corpo (`lib/i18n/titulo-da-tela-publica.ts`).
export const generateMetadata = () => tituloDaTelaPublica((t) => t("Criar conta"));

/**
 * Aceita `?invite=<token>`: é o caminho de quem foi convidado e ainda não tem
 * conta. Sem isso, essa pessoa criava uma conta comum, e o provisionamento —
 * sem encontrar vínculo nenhum — abria uma organização e a tornava admin dela.
 *
 * O token só é lido aqui para MONTAR a tela (esconder o nome da empresa, travar
 * o e-mail). Quem decide o que ele vale é o servidor, duas vezes: ao criar a
 * conta e ao confirmar o e-mail.
 *
 * ── A recusa por política (migration 0233) ──────────────────────────────────
 *
 * Quando a instalação está em `so_convite`, esta tela RECUSA em vez de mostrar
 * o formulário — mas só nesse modo, e só sem convite válido. Ela é a SUPERFÍCIE
 * da recusa, nunca a autoridade: `signUp()` e `/auth/confirm` recusam por conta
 * própria, porque esta tela é adulterável e a server action é chamável direto.
 *
 * Por que uma tela e não um 403 do proxy: um 403 cru não tem marca, não tem
 * idioma e não tem saída — é o `return` mudo que o invariante 6(c) do Sistema
 * Vivo proíbe, e é péssima primeira impressão de um produto que se vende pela
 * instalação. Medido: a regra de nginx que fazia isso numa instalação real
 * barrou junto o `/signup?invite=…`, porque proxy não sabe o que é um convite.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; plano?: string | string[]; moeda?: string | string[]; indica?: string }>;
}) {
  const { invite, plano, moeda, indica } = await searchParams;
  const payload = invite ? verifyInviteToken(invite) : null;
  const convite = invite && payload ? { token: invite, email: payload.email } : undefined;
  const conviteExpirado = Boolean(invite) && !payload;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const idioma = await idiomaDoVisitante(
    (user?.user_metadata?.locale as string | undefined) ?? null,
  );
  const t = (texto: string) => traduzir(texto, idioma);
  // O nome da marca vem do resolvedor que LÊ O BANCO (`marcaDaSaida`: banco
  // acima do `.env`, e nunca lança) — `branding()` só veria a semente do `.env`,
  // e o convite não muda isso (#2511, mesmo defeito das páginas `/legal`).
  const marca = await marcaDaSaida(null);
  // Com plano oferecido, o seletor aparece. O Google não leva a escolha: ele
  // some enquanto não há plano padrão — o gatilho recusaria a empresa —, e com
  // padrão a empresa dele nasce no padrão. Sem plano nenhum, nasce isenta e o
  // Google fica (doc 146, opção B). O critério é o de `lib/cobranca/cadastro.ts`,
  // o mesmo do gatilho. Leitura que falha não esconde nada: quem recusa é a action.
  const cadastro = convite ? null : await lerCadastroNaTela(createAdminClient());
  // Migration 9332: o link escolhe a moeda (`?moeda=`, ou a do `?plano=`), e o
  // seletor mostra só os planos nela. Sem pedido, a lista inteira, como sempre.
  const planos = planosNaMoedaDoLink(cadastro?.oferecidos ?? [], { moeda, plano });
  const selecao = selecionarPlanoDoLink(
    plano,
    planos,
    planoInicialDoSeletor(planos, cadastro?.padraoId ?? null),
    Boolean(invite),
  );
  // O Google atual cria no padrão; um link que escolheu um plano oferecido não
  // pode perdê-la. Link inválido ou instalação sem plano seguem a regra de sempre.
  const googleSemPlano = (cadastro?.exigeEscolha ?? false) || selecao.linkEscolheuPlano;

  // Convite VÁLIDO passa em qualquer modo — é o ponto inteiro do convite.
  const modo = convite ? null : await modoDeCadastro();
  const soPorConvite = modo === "so_convite";

  if (soPorConvite) {
    const podeComprar = await compraDiretaDisponivel(createAdminClient());
    return (
      <div className="space-y-6 text-center">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("Cadastro apenas por convite")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {conviteExpirado
              ? t(
                  "Esse convite expirou ou não é mais válido. Peça um novo a quem te convidou — esta instalação não aceita cadastro sem convite.",
                )
              : t(
                  "Esta instalação não aceita cadastro aberto. Se você foi convidado, use o link que chegou no seu e-mail — ele já vem com o convite.",
                )}
          </p>
        </div>
        {/* Cadastro fechado com venda pelo site: quem chega aqui sem convite tem por onde
            entrar. `<a>` e não `<Link>`: o prefetch abriria checkouts sozinho. */}
        {podeComprar && (
          <div className="space-y-2 rounded-md border p-4">
            <p className="text-sm">{t("Quer usar o sistema na sua empresa?")}</p>
            <Button asChild className="w-full">
              <a href="/comprar">{t("Começar meu teste grátis")}</a>
            </Button>
          </div>
        )}
        <Button asChild variant={podeComprar ? "outline" : "default"} className="w-full">
          <Link href="/login">{t("Entrar")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-bold tracking-tight">{t("Criar conta")}</h1>
        <p className="text-sm text-muted-foreground">
          {convite
            ? t("Crie sua senha para entrar na empresa que te convidou")
            : `${t("Comece a usar o")} ${marca.nome} ${t("em minutos")}`}
        </p>
        {modo === "com_aprovacao" && (
          <p className="text-sm text-muted-foreground">
            {t("Nesta instalação, a empresa só é criada depois da aprovação de quem administra.")}
          </p>
        )}
      </div>

      {conviteExpirado && (
        <p
          role="alert"
          className="rounded-md border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/30 dark:bg-amber-950/20"
        >
          {t(
            "Esse convite expirou ou não é mais válido. Peça um novo a quem te convidou — criar uma conta agora abriria uma empresa nova, e não é isso que você quer.",
          )}
        </p>
      )}

      {selecao.linkInvalido && (
        <p role="alert" className="rounded-md border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/30 dark:bg-amber-950/20">
          {t("O plano deste link não está disponível. Confira o plano e o período no seletor antes de continuar.")}
        </p>
      )}
      <SignupForm convite={convite} planos={planos} planoInicial={selecao.planoInicial} indicacao={indica} />
      {/* O convite atravessa o Google na URL de retorno: sem ele, quem foi
          convidado e cria a conta com Google ganharia uma empresa própria.
          Com o provedor desligado no GoTrue (#5504), o botão some e a frase do
          plano padrão some junto — sem botão, ela não teria do que falar. */}
      {googleSemPlano ? (
        <p className="text-center text-xs text-muted-foreground">{t("Para garantir que o plano selecionado seja contratado, conclua o cadastro com e-mail e senha.")}</p>
      ) : (
        <Suspense fallback={null}>
          <SeOGoogleNaoEstiverDesligado>
            <EntrarComGoogle convite={convite?.token} />
            {planos.length > 0 && (
              <p className="text-center text-xs text-muted-foreground">{t("Com o Google, a empresa começa no plano padrão. Para escolher outro, use e-mail e senha.")}</p>
            )}
          </SeOGoogleNaoEstiverDesligado>
        </Suspense>
      )}

      <p className="text-center text-sm text-muted-foreground">
        {t("Já tem conta?")}{" "}
        <Link
          href={
            convite
              ? `/login?next=${encodeURIComponent(`/team/accept-invite/${convite.token}`)}`
              : "/login"
          }
          className="font-medium text-foreground underline underline-offset-4"
        >
          {t("Entrar")}
        </Link>
      </p>
    </div>
  );
}
