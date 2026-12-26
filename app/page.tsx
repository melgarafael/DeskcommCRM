import Link from "next/link";
import { redirect } from "next/navigation";

import { LogotipoDoProduto } from "@/components/branding/MarcaDoProduto";
import {
  CenaDaAgenda,
  CenaDaCaixa,
  CenaDaConversa,
  CenaDoConteudo,
  CenaDoFunil,
  CenaDoResultado,
} from "@/components/inicio/cenas";
import { Button } from "@/components/ui/button";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaSaida, type MarcaDeSaida } from "@/lib/branding/saida";
import { lerCadastroNaTela } from "@/lib/cobranca/cadastro";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";
import { traduzir } from "@/lib/i18n/dicionario";
import { formatCents } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

/**
 * A página inicial pública.
 *
 * Quem tem sessão segue direto para o painel, como sempre foi. Quem não tem vê
 * uma página que diz o que o produto é e leva à política de privacidade e aos
 * termos — sem pedir login. A verificação de um app que pede dados de conta
 * Google exige exatamente isso: o revisor abre o endereço principal sem entrar e
 * precisa ver o nome do produto, o que ele faz e o link da política. Por isso o
 * nome sai ESCRITO no topo mesmo quando há logo, e a seção "Dados do Google"
 * não é enfeite: não a retire.
 *
 * `/` já é caminho público no `proxy` (`lib/auth/public-paths.ts`), então nada
 * lá muda. O nome vem da marca resolvida (`marcaDaSaida`: banco acima do
 * `.env`), nunca de texto fixo: uma imagem serve todas as marcas. Pelo mesmo
 * motivo o texto só afirma o que vale em TODA instalação — nada de
 * número de clientes, de depoimento nem de onde o servidor mora.
 *
 * "Criar conta" some quando o cadastro é só por convite: o botão levaria a uma
 * tela que recusa quem chegou por aqui.
 *
 * Os planos só aparecem com a cobrança ligada E algum plano marcado para ser
 * oferecido ao cliente: é a MESMA leitura do cadastro (`lerCadastroNaTela`), para
 * a página nunca anunciar um plano que o `/signup` não oferece.
 *
 * `getUser()` e nunca `getSession()`: o redirecionamento só vale para sessão que
 * o servidor de autenticação confirmou.
 */
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/app");

  const [marca, idioma, modo, cadastro] = await Promise.all([
    marcaDaSaida(null),
    idiomaDoVisitante(null),
    modoDeCadastro(),
    lerCadastroNaTela(createAdminClient()),
  ]);
  const t = (texto: string) => traduzir(texto, idioma);
  const aceitaCadastro = modo !== "so_convite";
  const planos = aceitaCadastro ? cadastro.oferecidos : [];
  const destino = aceitaCadastro
    ? { href: "/signup", rotulo: t("Criar conta") }
    : { href: "/login", rotulo: t("Entrar") };

  const recursos = [
    {
      titulo: t("Agentes de IA com o seu conteúdo"),
      texto: t("Respondem com base nos materiais da empresa e chamam uma pessoa quando é preciso."),
      cena: <CenaDoConteudo t={t} />,
    },
    {
      titulo: t("Uma caixa de entrada para a equipe"),
      texto: t("Todos atendem no mesmo lugar, e cada conversa mostra quem está com ela."),
      cena: <CenaDaCaixa t={t} />,
    },
    {
      titulo: t("Funil ligado à conversa"),
      texto: t("Cada negócio guarda a etapa, o valor e o histórico do cliente."),
      cena: <CenaDoFunil t={t} />,
    },
    {
      titulo: t("Agenda no atendimento"),
      texto: t("O cliente marca, remarca e cancela o horário sem sair da conversa."),
      cena: <CenaDaAgenda t={t} />,
    },
    {
      titulo: t("Resultado à vista"),
      texto: t("Conversão por etapa, motivos de perda e desempenho da equipe."),
      cena: <CenaDoResultado t={t} />,
    },
  ];

  const passos = [
    {
      titulo: t("Conecte o WhatsApp"),
      texto: t("Use o número que os seus clientes já conhecem."),
    },
    {
      titulo: t("Ensine o agente"),
      texto: t("Envie os materiais da empresa e diga como ele deve atender."),
    },
    {
      titulo: t("Acompanhe e assuma"),
      texto: t("Veja as conversas acontecendo e entre em qualquer uma."),
    },
  ];

  return (
    <div className="min-h-dvh bg-background text-text">
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <MarcaDoTopo marca={marca} />
          <nav aria-label={t("Navegação principal")} className="flex items-center gap-1 sm:gap-2">
            <Button asChild variant="ghost" className="hidden sm:inline-flex">
              <a href="#recursos">{t("Recursos")}</a>
            </Button>
            {planos.length > 0 ? (
              <Button asChild variant="ghost" className="hidden sm:inline-flex">
                <a href="#planos">{t("Planos")}</a>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link href="/login">{t("Entrar")}</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-2 lg:gap-16 lg:py-20">
          <div>
            <h1 className="text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl lg:text-5xl">
              {t("Responda a todos os clientes no WhatsApp, mesmo com a equipe ocupada")}
            </h1>
            <p className="mt-5 max-w-[60ch] text-lg leading-relaxed text-pretty text-text-muted">
              {t(
                "O {nome} reúne em um só lugar as conversas com os clientes, o funil de vendas, a agenda de atendimentos e agentes de inteligência artificial que respondem, qualificam o interesse e passam a conversa para uma pessoa quando é preciso.",
              ).replace("{nome}", () => marca.nome)}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild size="lg">
                <Link href={destino.href}>{destino.rotulo}</Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <a href="#recursos">{t("Ver o que ele faz")}</a>
              </Button>
            </div>
          </div>
          <CenaDaConversa t={t} />
        </section>

        <section
          id="recursos"
          aria-labelledby="titulo-recursos"
          className="mx-auto w-full max-w-6xl scroll-mt-4 px-4 py-12 sm:px-6 lg:py-20"
        >
          <h2
            id="titulo-recursos"
            className="max-w-[28ch] text-2xl font-bold tracking-tight text-balance sm:text-3xl"
          >
            {t("Do primeiro oi à venda fechada, sem trocar de sistema")}
          </h2>
          <div className="mt-10 space-y-14 lg:mt-16 lg:space-y-24">
            {recursos.map(({ titulo, texto, cena }, i) => (
              <div
                key={titulo}
                className="grid grid-cols-[minmax(0,1fr)] items-center gap-6 lg:grid-cols-2 lg:gap-16"
              >
                <div className={cn(i % 2 === 0 && "lg:order-2")}>
                  <h3 className="max-w-[22ch] text-xl font-bold tracking-tight text-balance sm:text-2xl">
                    {titulo}
                  </h3>
                  <p className="mt-3 max-w-[48ch] text-lg leading-relaxed text-pretty text-text-muted">
                    {texto}
                  </p>
                </div>
                {cena}
              </div>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="titulo-passos"
          className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 lg:py-20"
        >
          <h2 id="titulo-passos" className="text-2xl font-bold tracking-tight sm:text-3xl">
            {t("Como funciona")}
          </h2>
          <ol className="mt-8 grid gap-8 md:grid-cols-3">
            {passos.map(({ titulo, texto }, i) => (
              <li key={titulo}>
                <h3 className="font-semibold">
                  <span className="text-accent">{i + 1}.</span> {titulo}
                </h3>
                <p className="mt-1 leading-relaxed text-text-muted">{texto}</p>
              </li>
            ))}
          </ol>
        </section>

        {planos.length > 0 ? (
          <section
            id="planos"
            aria-labelledby="titulo-planos"
            className="scroll-mt-4 border-y border-border bg-surface"
          >
            <div className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 lg:py-20">
              <h2 id="titulo-planos" className="text-2xl font-bold tracking-tight sm:text-3xl">
                {t("Planos")}
              </h2>
              <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {planos.map((plano) => (
                  <li
                    key={plano.id}
                    className="flex min-w-0 flex-col rounded-lg border border-border bg-background p-6"
                  >
                    <h3 className="font-semibold break-words">{plano.nome}</h3>
                    <p className="mt-3">
                      <span className="text-3xl font-bold tracking-tight tabular-nums">
                        {formatCents(plano.preco_cents, plano.moeda)}
                      </span>{" "}
                      <span className="text-text-muted">
                        / {plano.intervalo === "ano" ? t("ano") : t("mês")}
                      </span>
                    </p>
                    <p className="mt-2 mb-6 text-text-muted">
                      {plano.trial_dias > 0
                        ? `${plano.trial_dias} ${t("dias de teste")}`
                        : t("sem período de teste")}
                    </p>
                    <Button asChild variant="outline" className="mt-auto">
                      <Link
                        href={`/signup?plano=${plano.id}`}
                        aria-label={`${t("Escolher este plano")}: ${plano.nome}`}
                      >
                        {t("Escolher este plano")}
                      </Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : null}

        <section className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 lg:py-20">
          <div className="rounded-xl bg-accent px-6 py-12 text-center text-accent-foreground sm:py-16">
            <h2 className="mx-auto max-w-[26ch] text-2xl font-bold tracking-tight text-balance sm:text-3xl">
              {t("A próxima mensagem já pode ter resposta")}
            </h2>
            <Button asChild size="lg" variant="secondary" className="mt-6">
              <Link href={destino.href}>{destino.rotulo}</Link>
            </Button>
          </div>
        </section>

        <section
          aria-labelledby="titulo-google"
          className="mx-auto w-full max-w-6xl px-4 pb-12 sm:px-6 lg:pb-20"
        >
          <h2 id="titulo-google" className="font-semibold">
            {t("Dados do Google")}
          </h2>
          <p className="mt-2 max-w-[75ch] leading-relaxed text-pretty text-text-muted">
            {t(
              "Quando a empresa conecta o Google Agenda, o {nome} mostra a ocupação da agenda e cria, altera e cancela os agendamentos pedidos pela própria pessoa. Quando conecta o Google Ads, devolve ao anúncio as vendas que ele trouxe. O uso dos dados do Google está descrito na",
            ).replace("{nome}", () => marca.nome)}{" "}
            <Link
              href="/legal/privacy#dados-do-google"
              className="text-text underline underline-offset-4"
            >
              {t("Política de Privacidade")}
            </Link>
            .
          </p>
        </section>
      </main>

      <footer className="border-t border-border">
        <nav
          aria-label={t("Documentos legais")}
          className="mx-auto flex w-full max-w-6xl flex-wrap gap-x-6 px-4 py-2 text-sm text-text-muted sm:px-6"
        >
          <Link
            href="/legal/privacy"
            className="inline-flex min-h-11 items-center underline-offset-4 hover:text-text hover:underline"
          >
            {t("Política de Privacidade")}
          </Link>
          <Link
            href="/legal/terms"
            className="inline-flex min-h-11 items-center underline-offset-4 hover:text-text hover:underline"
          >
            {t("Termos de Uso")}
          </Link>
        </nav>
      </footer>
    </div>
  );
}

/** Logo (quando há) e o nome sempre por escrito, para quem verifica o app. */
function MarcaDoTopo({ marca }: { marca: MarcaDeSaida }) {
  if (
    marcaEhADoProduto({ name: marca.nome, logoUrl: marca.logoUrl ?? marca.logoDarkUrl ?? null })
  ) {
    return <LogotipoDoProduto nome={marca.nome} className="h-8 w-auto" />;
  }
  const claro = marca.logoUrl;
  const escuro = marca.logoDarkUrl;
  return (
    <p className="flex min-w-0 items-center gap-3 font-semibold tracking-tight">
      {/* <img> e não next/image: a URL é de quem hospeda, e a lista de domínios
          do next/image é fechada no build (mesmo motivo de `(public)/layout.tsx`). */}
      {claro ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={claro}
          alt=""
          className={cn(
            "h-8 w-auto max-w-32 object-contain",
            escuro ? "dark:hidden" : "rounded-sm dark:bg-white dark:p-1",
          )}
        />
      ) : null}
      {escuro ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={escuro} alt="" className="hidden h-8 w-auto max-w-32 object-contain dark:block" />
      ) : null}
      <span className="truncate">{marca.nome}</span>
    </p>
  );
}
