import { LinksRastreaveis } from "./_linksRastreaveis";
import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { listarLinks, metricasLinks } from "@/lib/plataformas-de-anuncio/rastreio/links";
/**
 * Configurações → Conversões. Onde o dono do tráfego conecta a conta de anúncios
 * e vê quais vendas foram (ou não foram) reportadas de volta.
 *
 * ── Por que esta tela nasce JUNTO com o mecanismo, e não depois ──────────────
 *
 * Invariante 6 da doutrina de restrição de canal: "nenhum mecanismo de backend
 * pode depender de estado configurável que não tenha tela para ver, tela para
 * mudar, e caminho visível de falha". A #144 mediu o preço de ignorar isso —
 * rodízio e visibilidade por atendente existiam INTEIROS, sem tela, e um
 * contribuidor abriu issue pedindo a feature que já estava construída.
 *
 * O handler de conversões teria caído no mesmo buraco, e pior: a falha mais
 * comum dele (`sem_valor`) é ACIONÁVEL por quem opera. Sem esta lista, "a Meta
 * não recebe minhas vendas" não teria resposta em lugar nenhum do produto.
 *
 * ── Por que ADMIN CLIENT para ler, diferente de `settings/marca` ─────────────
 *
 * A tela da marca lê `organizations` pelo client de sessão, porque a RLS
 * entrega essa linha a qualquer membro. Aqui não existe policy nenhuma:
 * `ad_platform_connections` e `ad_conversion_dispatches` têm RLS ligada com ZERO
 * policies e grants revogados de anon/authenticated (0204), exatamente para não
 * serem alcançáveis pela anon key que vai para o browser. Pelo client de sessão
 * esta página mostraria vazio para todo mundo — o gate de papel acima é o que
 * autoriza, e a leitura privilegiada acontece no servidor.
 *
 * ── Por que `admin`, e não `manager` ────────────────────────────────────────
 *
 * O objeto é uma credencial que escreve na conta de anúncios da empresa, ao lado
 * de billing e API tokens na mesma prancheta. Mesmo gate de `settings/marca`.
 */
import { ScriptDoSite } from "./_scriptDoSite";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import {
  contaEnviadas,
  lerEstadoDaConexao,
  lerPendencias,
  MOTIVO_LEGIVEL,
} from "@/lib/conversoes/estado-da-conexao";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  CHAVES_DE_UTM,
  montarCodigoDeOrigemDoSite,
  TAMANHO_MAXIMO_DO_CODIGO,
} from "@/lib/leads/origem-do-site";
import { formatCentsBRL } from "@/lib/money";
import {
  faltaParaConectarOGoogleAds,
  googleAdsEstaConfigurado,
} from "@/lib/plataformas-de-anuncio/google/config";
import { lerEstadoDaConexaoGoogle } from "@/lib/plataformas-de-anuncio/google/estado-da-conexao";
import { listarContasDeConversao } from "@/lib/plataformas-de-anuncio/google/contas-de-conversao";
import { lerEstadoDaCaptura } from "@/lib/plataformas-de-anuncio/landing-config";
import { createAdminClient } from "@/lib/supabase/admin";

import { ReprocessarConversao } from "./_reprocessar";
import { LinkDoNegocio } from "./_linkDoNegocio";
import { HistoricoDeEnvios } from "./_historico";
import { HistoricoDeCliques } from "./_historicoCliques";
import { lerHistoricoDeCliques } from "@/lib/conversoes/historico-de-cliques";
import { DiagnosticoGoogle } from "./_diagnostico";
import { RaioXDeRastreamento } from "./_raioX";
import { lerRaioXDeRastreamento } from "@/lib/conversoes/raio-x-rastreamento";
import { CentralDeConversoes } from "./_central";
import { lerResumoDaCentral } from "@/lib/conversoes/resumo-da-central";
import {
  lerDiagnosticoGoogle,
  lerFiltros,
  lerHistorico,
  rotuloDoEvento,
} from "@/lib/conversoes/historico";
import { FormularioDeCapturaDeUtm } from "./_formCapturaDeUtm";
import { FormularioDeConversoes } from "./_form";
import { FormularioDeConversoesGoogle } from "./_formGoogle";
import { DestinosVendaGoogle } from "./_destinosVendaGoogle";
import { listarDestinosVendaGoogle } from "@/lib/conversoes/destinos-venda-google";
import { IdentidadeDaConversao } from "./_identidadeDaMeta";
import { VendaPeloCanal } from "./_vendaPeloCanal";
import { OrigemPorHorario } from "./_origemPorHorario";
import { LeadSubmittedCausal } from "./_leadSubmittedCausal";
import { ativacaoLeadMeta } from "@/lib/conversoes/ativacao-lead-meta";
import { vendaPeloCanalLigada } from "@/lib/conversoes/venda-pelo-canal";
import { origemPorHorarioLigada } from "@/lib/leads/origem-por-horario";
import { identidadeDaMeta } from "@/lib/plataformas-de-anuncio/meta/identidade";
import { RegrasDeConversaoGoogle, type EtapaAberta } from "./_regrasGoogle";
import { listarRegrasGoogle } from "@/lib/conversoes/regras-google";
import { RegrasDeConversaoMeta } from "./_regrasMeta";
import { listarRegrasMeta } from "@/lib/conversoes/regras-meta";

export const metadata = { title: "Conversões" };
export const dynamic = "force-dynamic";

/** O que a volta do OAuth do Google Ads diz, traduzido — ver o callback. */
const ERRO_DO_GOOGLE_EM_PORTUGUES: Record<string, string> = {
  cancelado: "Você cancelou a autorização no Google. Nada foi conectado.",
  estado_invalido:
    'O link de conexão expirou ou é inválido. Clique em "Conectar com Google" de novo.',
  sem_codigo: "O Google não devolveu o código esperado. Tente de novo.",
  google_ads_nao_configurado:
    "Esta instalação ainda não tem as credenciais do Google Ads configuradas. Fale com quem administra o servidor.",
  troca_falhou: "Não consegui trocar o código pelo token de acesso. Tente conectar de novo.",
  sem_refresh_token:
    "O Google não devolveu a autorização de longa duração esperada. Tente conectar de novo.",
  cifra_indisponivel:
    "Esta instalação está sem a chave mestra de criptografia, e o token não foi gravado. Quem instalou o sistema precisa configurá-la.",
  erro_ao_gravar: "Não consegui gravar a conexão agora. Tente de novo em instantes.",
};

export default async function ConversoesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect("/403");
  }
  const parametros = await searchParams;
  const { erro: erroDoGoogle, ok: okDoGoogle } = parametros;
  const aba: "configuracao" | "historico" | "diagnostico" | "links" =
    parametros.aba === "historico" || parametros.aba === "diagnostico" || parametros.aba === "links"
      ? parametros.aba
      : "configuracao";

  const admin = createAdminClient();
  const [
    estado,
    pendencias,
    enviadas,
    estadoGoogle,
    estadoDaCaptura,
    canais,
    organizacao,
    capturaGoogle,
    etapas,
    regrasGoogle,
    regrasMeta,
    contasGoogleSugeridas,
    destinosVendaGoogle,
  ] = await Promise.all([
    lerEstadoDaConexao(admin, activeOrg.orgId),
    lerPendencias(admin, activeOrg.orgId),
    contaEnviadas(admin, activeOrg.orgId),
    lerEstadoDaConexaoGoogle(admin, activeOrg.orgId),
    lerEstadoDaCaptura(admin, "meta_ads_landing_pages", activeOrg.orgId),
    // Os números conectados viram SUGESTÃO no formulário de captura. Falhar
    // aqui não pode derrubar a tela inteira: sem sugestão, a pessoa digita.
    listSelectableChannels(admin, activeOrg.orgId).catch(() => null),
    // O `slug` é o `[org]` da rota pública, e não está no `ActiveOrg`.
    admin
      .from("organizations")
      .select("slug, settings, meta_lead_birth_enabled_at")
      .eq("id", activeOrg.orgId)
      .maybeSingle(),
    lerEstadoDaCaptura(admin, "google_ads_landing_pages", activeOrg.orgId),
    admin
      .from("crm_stages")
      .select("id, name, pipeline_id, crm_pipelines(name)")
      .eq("organization_id", activeOrg.orgId)
      .eq("is_won", false)
      .eq("is_lost", false)
      .order("position"),
    // Falha na leitura das regras não derruba a tela: o editor some e o resto fica.
    listarRegrasGoogle(admin, activeOrg.orgId).catch(() => null),
    listarRegrasMeta(admin, activeOrg.orgId).catch(() => null),
    // A MESMA autorização que o envio usa (#5359): a lista da tela e a
    // validação da gravação leem daqui, nunca das contas de relatório.
    aba === "configuracao"
      ? listarContasDeConversao(admin, activeOrg.orgId).catch(() => null)
      : null,
    aba === "configuracao" || aba === "diagnostico"
      ? listarDestinosVendaGoogle(admin, activeOrg.orgId).catch(() => null)
      : null,
  ]);
  // O nome que a pessoa reconhece para cada evento de etapa, das duas
  // plataformas — o Histórico e as pendências leem daqui.
  const nomePorEtapa = new Map((etapas.data ?? []).map((e) => [e.id, e.name]));
  const rotulosDeEtapa = [
    ...new Map(
      (regrasGoogle ?? []).map((r) => [
        r.eventName,
        {
          eventName: r.eventName,
          label: nomePorEtapa.get(r.stageId) ?? r.eventName,
        },
      ]),
    ).values(),
    ...(regrasMeta ?? []).map((r) => ({
      eventName: r.eventName,
      label: nomePorEtapa.get(r.stageId) ?? "",
    })),
  ];
  const linhaDaOrganizacao = organizacao.data as unknown as {
    slug: string | null;
    settings?: unknown;
    meta_lead_birth_enabled_at?: unknown;
  } | null;
  const slug = linhaDaOrganizacao?.slug ?? null;
  // Página / WABA gravadas pela tela (#2098) — a MESMA leitura que a credencial
  // faz no caminho do envio, para a tela e o envio nunca divergirem.
  const identidadeMeta = identidadeDaMeta(linhaDaOrganizacao?.settings);
  // As regras de etapa da Meta têm dois destinos: a conexão direta OU a ponte
  // do canal da conversa (a mesma chave da venda). Escondê-las sem a conexão
  // direta deixava quem só tem o canal com regras que enviam e que ninguém vê.
  const vendaPeloCanal = vendaPeloCanalLigada(linhaDaOrganizacao?.settings);
  // Etapas abertas agrupadas por funil, na ordem do funil; a primeira de cada
  // funil é onde o lead nasce (a sugestão "Novo lead" do recomendado).
  const vistosOsFunis = new Set<string>();
  const etapasAbertas: EtapaAberta[] = (
    (etapas.data ?? []) as Array<{
      id: string;
      name: string;
      pipeline_id: string;
      crm_pipelines: { name: string } | Array<{ name: string }> | null;
    }>
  )
    .map((e) => ({
      id: e.id,
      nome: e.name,
      pipelineId: e.pipeline_id,
      funil:
        (Array.isArray(e.crm_pipelines) ? e.crm_pipelines[0] : e.crm_pipelines)?.name ?? "Funil",
    }))
    .sort((a, b) => a.funil.localeCompare(b.funil))
    .map((e) => {
      const primeira = !vistosOsFunis.has(e.pipelineId);
      vistosOsFunis.add(e.pipelineId);
      return { id: e.id, nome: e.nome, funil: e.funil, primeira };
    });
  // As abas de leitura só consultam o que mostram: a de configuração não paga
  // o histórico, e o histórico não paga o diagnóstico.
  const filtrosDoHistorico = lerFiltros(parametros);
  const historico =
    aba === "historico"
      ? await lerHistorico(admin, activeOrg.orgId, filtrosDoHistorico).catch(() => null)
      : null;
  const historicoCliques =
    aba === "historico"
      ? await lerHistoricoDeCliques(admin, activeOrg.orgId).catch(() => null)
      : null;
  const diagnostico =
    aba === "diagnostico" && destinosVendaGoogle !== null
      ? await lerDiagnosticoGoogle(admin, activeOrg.orgId, {
          instalacaoConfigurada: googleAdsEstaConfigurado(estadoGoogle.api),
          habilitada: estadoGoogle.habilitada,
          temRefreshToken: estadoGoogle.temRefreshToken,
          customerId: estadoGoogle.customerId,
          temAcaoDeVenda:
            Boolean(estadoGoogle.conversionActionId) ||
            Boolean(destinosVendaGoogle?.some((d) => d.enabled)),
          etapasAbertas: etapasAbertas.length,
        }).catch(() => null)
      : null;
  const raioX =
    aba === "diagnostico"
      ? await lerRaioXDeRastreamento(admin, activeOrg.orgId, {
          exigirGoogleCustomerId: Boolean(destinosVendaGoogle?.some((d) => d.enabled)),
        }).catch(() => null)
      : null;

  const links =
    aba === "links" ? await listarLinks(admin, activeOrg.orgId).catch(() => null) : null;
  const metricas =
    aba === "links" ? await metricasLinks(admin, activeOrg.orgId).catch(() => null) : null;

  // G8: a Central — o resumo numérico do livro-razão (KPI, rollup por canal,
  // dedup, saúde da credencial de cada canal). Vem ANTES do formulário na aba
  // de configuração: é a visão de conjunto que o dono de tráfego abre
  // primeiro. Lê o MESMO livro que o Histórico; falha não derruba a tela.
  const central =
    aba === "configuracao"
      ? await lerResumoDaCentral(admin, activeOrg.orgId).catch(() => null)
      : null;

  // Lista ilegível não é "nenhum canal": a chave continua à mostra, e só some
  // quando a leitura deu certo e nenhum canal tem a ponte da venda.
  const temCanalQueEnvia = canais === null || canais.some((c) => c.reportaConversao);
  const numerosConectados = (canais ?? [])
    .map((c) => c.phone_number)
    .filter((n): n is string => Boolean(n));
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  /**
   * O exemplo do link é GERADO aqui, e não escrito à mão.
   *
   * Um exemplo fixo envelhece: no dia em que o contrato mudar, a tela passa a
   * ensinar um link que a ingestão não reconhece — e o defeito só apareceria na
   * atribuição de quem seguiu a instrução, meses depois. Gerando pelo mesmo
   * módulo que a ingestão lê, o exemplo é verdadeiro por construção.
   */
  const codigoDeExemplo =
    montarCodigoDeOrigemDoSite({ utm_source: "instagram", utm_campaign: "promo-junina" }) ?? "";
  const linkDeExemplo = `https://wa.me/5511999999999?text=${encodeURIComponent(
    `${t("Olá! Vim pelo site.")} ${codigoDeExemplo}`.trim(),
  )}`;

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <CabecalhoDaSubTela titulo={t("Conversões")} idioma={idioma}>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "Quando um negócio que veio de anúncio é marcado como ganho, o valor da venda volta para a plataforma que trouxe o cliente. É esse retorno que ensina o anúncio a procurar mais gente parecida com quem comprou.",
          )}
        </p>
      </CabecalhoDaSubTela>

      <nav className="flex gap-1 overflow-x-auto border-b" aria-label={t("Seções de conversões")}>
        {(
          [
            ["configuracao", t("Configuração")],
            ["historico", t("Histórico de envios")],
            ["diagnostico", t("Diagnóstico")],
            ["links", t("Links rastreáveis")],
          ] as const
        ).map(([chave, rotulo]) => (
          <a
            key={chave}
            href={chave === "configuracao" ? "?" : `?aba=${chave}`}
            aria-current={aba === chave ? "page" : undefined}
            className={
              // Sem -mb-px: overflow-x-auto força overflow-y auto, e o -mb-px transbordava 1px na vertical.
              aba === chave
                ? "shrink-0 border-b-2 border-primary px-3 py-2 text-sm font-medium whitespace-nowrap"
                : "shrink-0 px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground"
            }
          >
            {rotulo}
          </a>
        ))}
      </nav>

      {aba === "links" ? (
        links ? (
          <div className="flex flex-col gap-4">
            {/* A dedução só vale para link rastreável: é o clique dele que fica sem dono. */}
            <OrigemPorHorario
              key={`${activeOrg.orgId}:${origemPorHorarioLigada(linhaDaOrganizacao?.settings)}`}
              ligada={origemPorHorarioLigada(linhaDaOrganizacao?.settings)}
              idioma={idioma}
            />
            <LinksRastreaveis links={links} metricas={metricas} idioma={idioma} />
          </div>
        ) : (
          <p role="alert">
            {t("Não foi possível ler os links. Atualize a página para tentar novamente.")}
          </p>
        )
      ) : aba === "historico" ? (
        historico ? (
          <div className="flex flex-col gap-8">
            <HistoricoDeEnvios
              linhas={historico.linhas}
              total={historico.total}
              filtros={filtrosDoHistorico}
              regras={rotulosDeEtapa}
              idioma={idioma}
            />
            {historicoCliques ? (
              <HistoricoDeCliques linhas={historicoCliques} idioma={idioma} />
            ) : (
              <p role="alert" className="rounded-md border p-4 text-sm">
                {t(
                  "Não consegui ler o histórico de cliques agora. Atualize a página em instantes.",
                )}
              </p>
            )}
          </div>
        ) : (
          <p className="rounded-md border p-4 text-sm">
            {t("Não consegui ler o histórico agora. Atualize a página em instantes.")}
          </p>
        )
      ) : aba === "diagnostico" ? (
        <div className="flex flex-col gap-8">
          {raioX ? (
            <RaioXDeRastreamento resumo={raioX} idioma={idioma} />
          ) : (
            <p className="rounded-md border p-4 text-sm">
              {t(
                "Não consegui ler o raio-x de rastreamento agora. Atualize a página em instantes.",
              )}
            </p>
          )}
          {diagnostico ? (
            <DiagnosticoGoogle itens={diagnostico} idioma={idioma} />
          ) : (
            <p className="rounded-md border p-4 text-sm">
              {t("Não consegui ler o diagnóstico agora. Atualize a página em instantes.")}
            </p>
          )}
        </div>
      ) : (
        <>
          {erroDoGoogle && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm">
              {t(
                ERRO_DO_GOOGLE_EM_PORTUGUES[erroDoGoogle] ??
                  "Não consegui conectar com o Google Ads.",
              )}
            </div>
          )}
          {okDoGoogle && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm">
              {t("Google Ads autorizado. Agora informe a conta e a ação de conversão abaixo.")}
            </div>
          )}

          {estado.conectada && !estado.habilitada && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
              {t(
                "O envio está pausado. As vendas continuam sendo registradas aqui, mas não vão para a plataforma enquanto isto estiver desligado.",
              )}
            </div>
          )}

          {estado.testEventCode && (
            <div className="rounded-md border border-sky-500/40 bg-sky-500/10 p-4 text-sm">
              {t(
                "Modo de teste ligado: as vendas vão marcadas como teste e não contam para a otimização. Apague o código de teste quando terminar de conferir.",
              )}
            </div>
          )}

          {central ? (
            <CentralDeConversoes
              resumo={central}
              truncado={central.truncado}
              idioma={idioma}
            />
          ) : (
            <p role="alert" className="rounded-md border border-destructive/40 p-4 text-sm">
              {t("Não consegui ler a Central agora. Atualize a página em instantes.")}
            </p>
          )}

          <FormularioDeConversoes estado={estado} idioma={idioma} />
          {organizacao.error || !linhaDaOrganizacao ? (
            <p role="alert" className="rounded-md border border-destructive/40 p-4 text-sm">
              {t(
                "Não foi possível ler a ativação de LeadSubmitted. Atualize a página para tentar novamente.",
              )}
            </p>
          ) : (
            <LeadSubmittedCausal
              key={`${activeOrg.orgId}:${ativacaoLeadMeta(linhaDaOrganizacao.meta_lead_birth_enabled_at) !== null}`}
              ligado={ativacaoLeadMeta(linhaDaOrganizacao.meta_lead_birth_enabled_at) !== null}
              idioma={idioma}
            />
          )}
          <VendaPeloCanal
            ligada={vendaPeloCanal}
            idioma={idioma}
            temCanalQueEnvia={temCanalQueEnvia}
          />
          {estado.conectada && (
            <IdentidadeDaConversao
              pageId={identidadeMeta.pageId}
              whatsappBusinessAccountId={identidadeMeta.whatsappBusinessAccountId}
              idioma={idioma}
            />
          )}
          {(estado.conectada || vendaPeloCanal) && !etapas.error && regrasMeta && (
            <RegrasDeConversaoMeta
              etapas={etapasAbertas}
              regras={regrasMeta}
              idioma={idioma}
              conexaoDireta={estado.conectada}
            />
          )}
          <FormularioDeConversoesGoogle
            estado={estadoGoogle}
            idioma={idioma}
            configurado={googleAdsEstaConfigurado(estadoGoogle.api)}
            dataManagerConfigurado={googleAdsEstaConfigurado("data_manager")}
            falta={faltaParaConectarOGoogleAds(estadoGoogle.api)}
            podeCriarAcao={googleAdsEstaConfigurado("google_ads")}
          />
          {googleAdsEstaConfigurado(estadoGoogle.api) && estadoGoogle.temRefreshToken && (
            <DestinosVendaGoogle
              key={`${activeOrg.orgId}:${destinosVendaGoogle === null ? "erro" : "lido"}`}
              destinos={destinosVendaGoogle}
              idioma={idioma}
              categoria={estadoGoogle.categoriaDaVenda ?? "PURCHASE"}
              contasSugeridas={contasGoogleSugeridas?.ok ? contasGoogleSugeridas.contas : []}
              podeCriarAcao={googleAdsEstaConfigurado("google_ads")}
            />
          )}
          {googleAdsEstaConfigurado(estadoGoogle.api) && !etapas.error && regrasGoogle && (
            <RegrasDeConversaoGoogle
              etapas={etapasAbertas}
              regras={regrasGoogle}
              idioma={idioma}
              contaPadraoId={estadoGoogle.customerId}
              contaPadraoMcc={estadoGoogle.loginCustomerId}
              contasSugeridas={contasGoogleSugeridas?.ok ? contasGoogleSugeridas.contas : []}
              autorizacaoDeEnvio={
                estadoGoogle.temRefreshToken
                  ? {
                      customerId: estadoGoogle.customerId,
                      loginCustomerId: estadoGoogle.loginCustomerId,
                    }
                  : null
              }
              listaIndisponivel={contasGoogleSugeridas !== null && !contasGoogleSugeridas.ok}
              podeCriarAcao={googleAdsEstaConfigurado("google_ads") && estadoGoogle.temRefreshToken}
            />
          )}

          {slug && (
            <FormularioDeCapturaDeUtm
              plataforma="google"
              estado={capturaGoogle}
              idioma={idioma}
              slug={slug}
              numerosConectados={numerosConectados}
            />
          )}

          <p className="text-sm text-muted-foreground">
            {t(
              "Aceite da API não confirma atribuição ao anúncio. Confira os diagnósticos no gerenciador da plataforma. Depois de corrigir uma pendência, use o botão de reprocessamento.",
            )}
          </p>
          <section className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-lg font-semibold">{t("Conversões que não foram reportadas")}</h2>
              <span className="text-sm text-muted-foreground">
                {enviadas} {t("conversões aceitas pela plataforma")}
              </span>
            </div>

            {pendencias.length === 0 ? (
              <p className="rounded-md border p-4 text-sm text-muted-foreground">
                {/*
              Ausência de pendência tem DUAS causas com significados opostos, e
              dizer só "tudo certo" esconderia a segunda: ou nada falhou, ou nunca
              fechou uma venda vinda de anúncio. Quem acabou de conectar precisa
              saber que a lista vazia ainda não prova que funciona.
            */}
                {t(
                  "Nenhuma pendência. Ainda pode não haver vendas ou qualificações com origem em anúncio.",
                )}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left">
                    <tr>
                      <th className="p-3 font-medium">{t("Negócio")}</th>
                      <th className="p-3 font-medium">{t("Evento")}</th>
                      <th className="p-3 font-medium">{t("Origem")}</th>
                      <th className="p-3 font-medium">{t("Valor")}</th>
                      <th className="p-3 font-medium">{t("O que houve")}</th>
                      <th className="p-3 font-medium">{t("Quando")}</th>
                      <th className="p-3 font-medium">{t("Próximo passo")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendencias.map((p) => (
                      <tr key={`${p.leadId}:${p.evento}`} className="border-t align-top">
                        <td className="p-3">
                          <LinkDoNegocio className="underline underline-offset-2" leadId={p.leadId}>
                            {p.tituloDoLead ?? t("(sem título)")}
                          </LinkDoNegocio>
                        </td>
                        <td className="p-3">
                          {p.evento.startsWith("MetaEtapa:")
                            ? [
                                t("Entrada na etapa"),
                                rotulosDeEtapa.find((r) => r.eventName === p.evento)?.label,
                              ]
                                .filter(Boolean)
                                .join(" ")
                            : t(rotuloDoEvento(p.evento, rotulosDeEtapa))}
                        </td>
                        <td className="p-3">
                          {p.plataforma === "meta_ads"
                            ? "Meta Ads"
                            : p.plataforma === "google_ads"
                              ? "Google Ads"
                              : "—"}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {p.valorCentavos === null ? "—" : formatCentsBRL(p.valorCentavos)}
                        </td>
                        <td className="p-3">
                          <span>{t(MOTIVO_LEGIVEL[p.motivo ?? ""] ?? p.motivo ?? "—")}</span>
                          {p.detalhe && (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {p.detalhe}
                            </span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap text-muted-foreground">
                          {new Date(p.tentadoEm).toLocaleString(idioma)}
                        </td>
                        <td className="p-3">
                          <ReprocessarConversao
                            leadId={p.leadId}
                            idioma={idioma}
                            evento={p.evento}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/*
        Condição 3 da decisão da #924: "quem opera encontra a explicação de como
        montar o link do WhatsApp com o código".

        Mora nesta tela porque esta é a tela da atribuição — a mesma que já
        responde "a Meta recebeu minhas vendas?". O mecanismo do site não tem
        outra superfície: sem este texto, o contrato do link existiria só no
        código, e quem monta o botão da landing page não teria onde descobrir o
        formato nem os limites.
      */}
          {slug ? (
            <ScriptDoSite
              slug={slug}
              google={capturaGoogle}
              meta={estadoDaCaptura}
              idioma={idioma}
            />
          ) : null}
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{t("Quem chegou pelo site")}</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {t(
                "Quando a pessoa vê a campanha numa página sua e toca num botão que abre o WhatsApp, o link desse botão pode levar a origem junto. O código abaixo vai no texto da mensagem, e a conversa entra no CRM já com a origem do site.",
              )}
            </p>

            <div className="rounded-md border p-4 text-sm">
              <p className="font-medium">{t("Como montar o link do botão")}</p>
              <ol className="mt-2 flex list-decimal flex-col gap-2 pl-5">
                <li>
                  {t(
                    "Monte o texto que a pessoa vai enviar — uma saudação basta — e termine com o código.",
                  )}
                </li>
                <li>
                  {t(
                    "Troque o número pelo WhatsApp da empresa e o texto pelo seu, mantendo o código no fim:",
                  )}
                </li>
              </ol>
              <code className="mt-3 block overflow-x-auto rounded-md bg-muted/50 p-2 text-xs break-all">
                {linkDeExemplo}
              </code>
              {/*
            A LISTA DE CHAVES VEM DO MÓDULO, e não da frase — mesma razão que o
            exemplo logo acima é gerado e não escrito à mão. Enquanto os nomes
            moravam dentro do texto traduzido, acrescentar uma chave exigia
            lembrar de dois arquivos, e esquecer o segundo deixava a tela
            ensinando uma lista incompleta em português e em espanhol.

            O nome entra FORA do `t()` de propósito: `traduzir()` casa a string
            EXATA, e um template literal não casaria chave nenhuma.
          */}
              <p className="mt-3 text-xs text-muted-foreground">
                {t("Este exemplo foi gerado por esta tela. Os campos que o código aceita são:")}{" "}
                {CHAVES_DE_UTM.join(", ")}.
              </p>
            </div>

            {/*
          O endereço de captura é o caminho RECOMENDADO, e o código acima
          continua valendo: quem já montou link com ele não precisa mexer em
          nada. A diferença é quem monta o marcador — lá é a página, aqui é o
          servidor, e por isso só este dispensa script.
        */}
            {slug ? (
              <FormularioDeCapturaDeUtm
                estado={estadoDaCaptura}
                idioma={idioma}
                slug={slug}
                numerosConectados={numerosConectados}
              />
            ) : (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                {t(
                  "Esta organização ainda não tem um apelido de URL, e o endereço de captura precisa de um. Fale com quem administra o servidor.",
                )}
              </div>
            )}

            <ul className="flex max-w-2xl list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
              <li>
                {t(
                  "O código vale só na primeira mensagem do contato: quem recebe um link encaminhado não ganha a origem de quem encaminhou.",
                )}
              </li>
              <li>
                {t(
                  "Ele nunca sobrescreve uma origem já gravada, inclusive a de anúncio: quem chegou do Meta ou do Google antes mantém o anúncio.",
                )}
              </li>
              <li>
                {t(
                  "Só campos de campanha viajam no código, e nenhum dado pessoal: nome, telefone, e-mail e documento ficam de fora.",
                )}{" "}
                {t("O código inteiro tem um teto de")} {TAMANHO_MAXIMO_DO_CODIGO} {t("caracteres.")}
              </li>
              <li>
                {t(
                  'A origem aparece na ficha do contato e no filtro "Site (landing page)" da lista de contatos.',
                )}
              </li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
