import Link from "next/link";
import { redirect } from "next/navigation";

import { LogotipoDoProduto } from "@/components/branding/MarcaDoProduto";
import {
  CenaDaAgenda,
  CenaDaEquipe,
  CenaDoAtendimento,
  CenaDoConteudo,
  CenaDoFunil,
  CenaDoResultado,
  FaixaDeCanais,
} from "@/components/inicio/cenas";
import { Button } from "@/components/ui/button";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaSaida } from "@/lib/branding/saida";
import type { MarcaDeSaida } from "@/lib/branding/saida";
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
 * nome sai ESCRITO no topo mesmo quando há logo, e o texto sobre os dados do
 * Google não é enfeite: não o retire, em nenhuma das duas versões da página.
 *
 * `/` já é caminho público no `proxy` (`lib/auth/public-paths.ts`), então nada
 * lá muda. O nome vem da marca resolvida (`marcaDaSaida`: banco acima do
 * `.env`), nunca de texto fixo: uma imagem serve todas as marcas. Pelo mesmo
 * motivo o texto só afirma o que vale em TODA instalação — nada de
 * número de clientes, de depoimento nem de onde o servidor mora.
 *
 * São duas versões. A APRESENTAÇÃO (cenas, planos, "Criar conta") vende contas,
 * e por isso só aparece na instalação que as vende: cobrança ligada, algum plano
 * marcado para ser oferecido ao cliente e cadastro que não seja só por convite. É
 * a MESMA leitura do cadastro (`lerCadastroNaTela`), para a página nunca anunciar
 * um plano que o `/signup` não oferece. Nas demais fica a `PaginaSimples`: numa
 * instalação de uma empresa só, quem abre o endereço é cliente dela, não
 * comprador do CRM.
 *
 * `getUser()` e nunca `getSession()`: o redirecionamento só vale para sessão que
 * o servidor de autenticação confirmou.
 */
export const dynamic = "force-dynamic";

// Sobre o degrau 900 da marca, `bg-accent` pode sumir (marca escura) e os textos
// do tema não valem: aqui botão e link usam as pontas claras da própria rampa.
const BOTAO_NO_FUNDO_DA_MARCA =
  "bg-accent-50 text-accent-950 hover:bg-accent-200 focus-visible:ring-accent-200 focus-visible:ring-offset-accent-900";
const LINK_NO_FUNDO_DA_MARCA =
  "text-accent-50 hover:bg-accent-50 hover:text-accent-950 focus-visible:ring-accent-200 focus-visible:ring-offset-accent-900";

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
  const planos = modo === "so_convite" ? [] : cadastro.oferecidos;
  if (planos.length === 0) return <PaginaSimples nome={marca.nome} t={t} />;

  // Um fio só: a conversa da Ana. A hora é a ordem da história, e por isso está
  // escrita em cada parada (as mesmas horas da conversa do topo).
  const recursos = [
    {
      quando: "14:02",
      titulo: t("Agentes de IA com o seu conteúdo"),
      texto: t("Respondem com base nos materiais da empresa e chamam uma pessoa quando é preciso."),
      Cena: CenaDoConteudo,
    },
    {
      quando: "14:03",
      titulo: t("Agenda no atendimento"),
      texto: t("O cliente marca, remarca e cancela o horário sem sair da conversa."),
      Cena: CenaDaAgenda,
    },
    {
      quando: "14:05",
      titulo: t("Uma caixa de entrada para a equipe"),
      texto: t("Todos atendem no mesmo lugar, e cada conversa mostra quem está com ela."),
      Cena: CenaDaEquipe,
    },
    {
      quando: "14:20",
      titulo: t("Funil ligado à conversa"),
      texto: t("Cada negócio guarda a etapa, o valor e o histórico do cliente."),
      Cena: CenaDoFunil,
    },
    {
      quando: t("Fim do mês"),
      titulo: t("Resultado à vista"),
      texto: t("Conversão por etapa, motivos de perda e desempenho da equipe."),
      Cena: CenaDoResultado,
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
              <a href="#recursos">{t("Funcionalidades")}</a>
            </Button>
            <Button asChild variant="ghost" className="hidden sm:inline-flex">
              <a href="#planos">{t("Planos")}</a>
            </Button>
            <Button asChild variant="outline">
              <Link href="/login">{t("Entrar")}</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main>
        {/* O fundo é o degrau 900 da rampa da marca: `lib/branding/rampa.ts` prende as
            pontas da escada, então o texto 50 lê sobre QUALQUER cor que o
            administrador escolher, no tema claro e no escuro. Vigiado em
            `app/page.test.tsx`. */}
        <section className="bg-accent-900 text-accent-50">
          <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pt-12 pb-32 sm:px-6 sm:pb-40 lg:grid-cols-12 lg:gap-x-12 lg:pt-20">
            <h1 className="text-4xl leading-[1.08] font-bold tracking-tight text-balance sm:text-5xl lg:col-span-7 lg:text-6xl">
              {t("Responda a todos os clientes no WhatsApp, mesmo com a equipe ocupada")}
            </h1>
            <div className="lg:col-span-5 lg:self-end">
              <p className="max-w-[60ch] text-lg leading-relaxed text-pretty">
                {t(
                  "O {nome} reúne em um só lugar as conversas com os clientes, o funil de vendas, a agenda de atendimentos e agentes de inteligência artificial que respondem, qualificam o interesse e passam a conversa para uma pessoa quando é preciso.",
                ).replace("{nome}", () => marca.nome)}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Button asChild size="lg" className={BOTAO_NO_FUNDO_DA_MARCA}>
                  <Link href="/signup">{t("Criar conta")}</Link>
                </Button>
                <Button asChild size="lg" variant="ghost" className={LINK_NO_FUNDO_DA_MARCA}>
                  <a href="#recursos">{t("Ver o que ele faz")}</a>
                </Button>
              </div>
            </div>
          </div>
        </section>

        <div className="mx-auto -mt-24 w-full max-w-6xl px-4 sm:-mt-28 sm:px-6">
          <CenaDoAtendimento t={t} marca={<MarcaDoTopo marca={marca} />} />
        </div>

        <section
          aria-labelledby="titulo-canais"
          className="mx-auto w-full max-w-6xl px-4 pt-10 sm:px-6"
        >
          <h2 id="titulo-canais" className="mb-4 text-text-muted">
            {t("Os canais que os seus clientes já usam, na mesma caixa de entrada")}
          </h2>
          <FaixaDeCanais t={t} />
        </section>

        <section
          id="recursos"
          aria-labelledby="titulo-recursos"
          className="mx-auto w-full max-w-6xl scroll-mt-4 px-4 pt-20 pb-12 sm:px-6 lg:pt-32 lg:pb-20"
        >
          <h2
            id="titulo-recursos"
            className="max-w-[20ch] text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl lg:text-5xl"
          >
            {t("Do primeiro oi à venda fechada, sem trocar de sistema")}
          </h2>
          <p className="mt-4 max-w-[60ch] text-lg leading-relaxed text-text-muted">
            {t("Ana, uma cliente de exemplo, escreve às 14:02. Siga a conversa até a venda.")}
          </p>
          <ol className="mt-4 lg:mt-10">
            {recursos.map(({ quando, titulo, texto, Cena }, i) => (
              <li
                key={titulo}
                className="lg:grid lg:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] lg:items-center lg:gap-x-6 lg:py-12"
              >
                <div className="relative lg:order-2 lg:flex lg:items-center lg:justify-center lg:self-stretch">
                  <span
                    aria-hidden
                    className="inicio-fio ml-8 block h-14 w-px bg-accent-300 lg:absolute lg:-inset-y-12 lg:left-1/2 lg:ml-0 lg:h-auto dark:bg-accent-700"
                  />
                  <p className="relative inline-block rounded-full border border-accent-300 bg-background px-4 py-1.5 text-sm font-semibold tabular-nums dark:border-accent-700">
                    {quando}
                  </p>
                </div>
                <div className={cn("mt-5 lg:mt-0", i % 2 === 0 ? "lg:order-1" : "lg:order-3")}>
                  <h3 className="max-w-[22ch] text-2xl leading-tight font-bold tracking-tight text-balance sm:text-3xl">
                    {titulo}
                  </h3>
                  <p className="mt-3 max-w-[42ch] text-lg leading-relaxed text-pretty text-text-muted">
                    {texto}
                  </p>
                </div>
                <div className={cn("mt-6 lg:mt-0", i % 2 === 0 ? "lg:order-3" : "lg:order-1")}>
                  <Cena t={t} idioma={idioma} rotulo={titulo} />
                </div>
              </li>
            ))}
          </ol>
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
                <h3 className="text-xl font-bold tracking-tight">
                  {i + 1}. {titulo}
                </h3>
                <p className="mt-2 max-w-[40ch] leading-relaxed text-text-muted">{texto}</p>
              </li>
            ))}
          </ol>
        </section>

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
                  <Button
                    asChild
                    size="lg"
                    variant={plano.id === cadastro.padraoId ? "primary" : "outline"}
                    className="mt-auto"
                  >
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

        <section
          aria-labelledby="titulo-google"
          className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 lg:py-16"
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

        <section className="bg-accent-900 text-accent-50">
          <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
            <p className="inline-block max-w-full rounded-lg rounded-bl-none bg-accent-50 px-4 py-3 text-lg text-accent-950">
              {t("Oi! Vocês ainda estão atendendo?")}
            </p>
            <h2 className="mt-8 max-w-[22ch] text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl lg:text-5xl">
              {t("A próxima mensagem já pode ter resposta")}
            </h2>
            <Button asChild size="lg" className={cn("mt-8", BOTAO_NO_FUNDO_DA_MARCA)}>
              <Link href="/signup">{t("Criar conta")}</Link>
            </Button>
          </div>
        </section>
      </main>

      <footer>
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

/** A página de quem não vende contas: diz o que o sistema faz e leva ao login. */
function PaginaSimples({ nome, t }: { nome: string; t: (texto: string) => string }) {
  return (
    <div className="min-h-screen bg-muted/40">
      <header className="border-b bg-background">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 px-6 py-4">
          <p className="text-sm font-semibold tracking-tight">{nome}</p>
          <Link
            href="/login"
            className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted"
          >
            {t("Entrar")}
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl space-y-6 px-6 py-12">
        <div className="space-y-3">
          <h1 className="text-3xl font-semibold tracking-tight">{nome}</h1>
          <p className="text-lg text-muted-foreground">
            {t("Atendimento e vendas pelo WhatsApp, com agentes de inteligência artificial.")}
          </p>
        </div>

        <p className="leading-relaxed">
          {t(
            "O {nome} reúne em um só lugar as conversas com os clientes, o funil de vendas, a agenda de atendimentos e agentes de inteligência artificial que respondem, qualificam o interesse e passam a conversa para uma pessoa quando é preciso.",
          ).replace("{nome}", () => nome)}
        </p>

        <p className="leading-relaxed">
          {t(
            "Quando a empresa conecta o Google Agenda, o {nome} mostra a ocupação da agenda e cria, altera e cancela os agendamentos pedidos pela própria pessoa. Quando conecta o Google Ads, devolve ao anúncio as vendas que ele trouxe. O uso dos dados do Google está descrito na",
          ).replace("{nome}", () => nome)}{" "}
          <Link href="/legal/privacy#dados-do-google" className="underline underline-offset-2">
            {t("Política de Privacidade")}
          </Link>
          .
        </p>
      </main>

      <footer className="border-t bg-background">
        <nav className="mx-auto flex w-full max-w-3xl flex-wrap gap-x-6 gap-y-2 px-6 py-4 text-sm">
          <Link href="/legal/privacy" className="underline underline-offset-2">
            {t("Política de Privacidade")}
          </Link>
          <Link href="/legal/terms" className="underline underline-offset-2">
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
