import { metadataDoAdmin } from "@/app/admin/_metadata";
import { notFound } from "next/navigation";

import { ModelosDosPlanos } from "@/components/admin/cobranca/ModelosDeIa";
import { catalogoDaInstalacao, modelosLiberados } from "@/lib/ai/modelos-do-plano/regra";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { loadAuthUser } from "@/lib/auth/server";
import { enderecoDaDocumentacao } from "@/lib/branding";
import { marcaDaSaida } from "@/lib/branding/saida";
import { linkDeCompra } from "@/lib/cobranca/compra-direta";
import { toleranciaDias } from "@/lib/cobranca/configuracao";
import { diaNoFuso, listarRepasses, relatorioDasIndicacoes } from "@/lib/cobranca/indicacao";
import { lerPercentualDeIndicacao } from "@/lib/cobranca/percentual-de-comissao";
import { lerVisaoGeral, montarChecklist } from "@/lib/cobranca/visao-geral";
import { env } from "@/lib/env";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { COLUNAS_DO_PLANO } from "@/lib/schemas/cobranca-plano";
import { createAdminClient } from "@/lib/supabase/admin";

import { AbasDaCobranca } from "./_abas";
import { lerClientesDaPagina } from "./_clientes-da-pagina";
import { ClientesDaCobranca, type ClienteDaTela } from "./_clientes-da-cobranca";
import { ABAS_DA_COBRANCA, type AbaDaCobranca } from "./_abas-lista";
import { ConexaoDaCobranca } from "./_conexao";
import { emailConfigurado } from "@/lib/email/roteador";
import { IndicacoesDaCobranca } from "./_indicacoes";
import { PlanosDaInstalacao, type PlanoDaTela } from "./_planos";
import { ReguaDaCobranca } from "./_regua";
import { FaixaDoModoDeTeste, VisaoGeral } from "./_visao-geral";

export const generateMetadata = metadataDoAdmin({ title: "Cobrança — Admin Plataforma" });
export const dynamic = "force-dynamic";

/**
 * /admin/cobranca (spec da cobrança do revendedor §9), em abas: Visão geral
 * (checklist, saúde, problemas), Conexão, Régua, Planos e Clientes. Chave
 * desligada → 404. Dar prazo, isentar e trocar plano moram no card do tenant
 * (o "Abrir" leva lá, Divergência 45); a lista tem o que recupera receita já:
 * "Em atraso desde" e "Copiar link de pagamento". Leitura que falha LANÇA.
 */
/** Tamanhos do rodapé padronizado; fora deles, o padrão. */
const TAMANHOS_DA_LISTA = [20, 50, 100] as const;

export default async function CobrancaPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string; pagina?: string; tamanho?: string }>;
}) {
  await requirePlatformAdmin();
  const idioma = normalizarIdioma((await loadAuthUser())?.idioma);
  const t = (texto: string) => traduzir(texto, idioma);
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) notFound();
  const { aba, pagina: paginaDaUrl, tamanho: tamanhoDaUrl } = await searchParams;
  // A lista de clientes pagina NO BANCO (ver `lerClientesDaPagina`).
  const tamanho =
    TAMANHOS_DA_LISTA.find((n) => String(n) === tamanhoDaUrl) ?? TAMANHOS_DA_LISTA[0];
  const paginaPedida = Math.max(1, Math.trunc(Number(paginaDaUrl)) || 1);
  const inicial: AbaDaCobranca = ABAS_DA_COBRANCA.find((a) => a === aba) ?? "visao-geral";

  // O percentual da instalação vira `bps` nas duas leituras (#6442). A leitura
  // do percentual começa junto com as outras; o relatório espera por ela.
  const leituraDoPercentual = lerPercentualDeIndicacao();
  const [planos, clientes, visao, tolerancia, indicacoes, repasses, liberados, modelos, instalacao, linkDaCompra] = await Promise.all([
    admin.from("cobranca_planos").select(COLUNAS_DO_PLANO).order("nome"),
    lerClientesDaPagina(admin, paginaPedida, tamanho),
    lerVisaoGeral(admin),
    toleranciaDias(),
    leituraDoPercentual.then((percentual) =>
      relatorioDasIndicacoes(admin, { bps: percentual.bps }),
    ),
    listarRepasses(admin),
    modelosLiberados(),
    catalogoDaInstalacao(admin),
    marcaDaSaida(null),
    linkDeCompra(admin),
  ]);
  const percentualDeComissao = (await leituraDoPercentual).percentual;
  if (planos.error || clientes.error) {
    throw new Error(
      t("cobrança: leitura falhou ({codigo})").replace("{codigo}", () =>
        String(planos.error?.code ?? clientes.error?.code),
      ),
    );
  }
  const lista = (planos.data ?? []) as PlanoDaTela[];
  const nomeDoPlano = new Map(lista.map((p) => [p.id, p.nome]));
  const pagantes = (clientes.data ?? []) as unknown as ClienteDaTela[];
  const totalDeClientes = clientes.count ?? pagantes.length;
  const agora = new Date();
  const hoje = diaNoFuso(agora);

  const clientesDaTela = (
    <ClientesDaCobranca
      pagantes={pagantes}
      totalDeClientes={totalDeClientes}
      pagina={clientes.pagina}
      tamanho={tamanho}
      nomeDoPlano={nomeDoPlano}
      idioma={idioma}
      agora={agora}
      emailDisponivel={await emailConfigurado().catch(() => false)}
    />
  );

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Cobrança dos seus clientes")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Os planos que você vende e as empresas que pagam. Empresa sem plano é isenta: não paga e não tem limites.")}
        </p>
      </header>
      <FaixaDoModoDeTeste modo={visao.modo} idioma={idioma} />
      <AbasDaCobranca
        inicial={inicial}
        paineis={{
          "visao-geral": <VisaoGeral dados={visao} checklist={montarChecklist(visao)} idioma={idioma} agora={agora} />,
          conexao: <ConexaoDaCobranca provedor={visao.provedor} modo={visao.modo} last4={visao.chaveLast4} urlDoWebhook={visao.urlDoWebhook} />,
          regua: <ReguaDaCobranca tolerancia={tolerancia} />,
          planos: (
            <div className="space-y-4">
              <PlanosDaInstalacao planos={lista} linkDeCompra={linkDaCompra} />
              <ModelosDosPlanos
                modelos={modelos}
                atuais={liberados}
                guiaHref={enderecoDaDocumentacao("docs/saas/cobranca.md#modelos-de-ia-nos-planos", {
                  name: instalacao.nome,
                  logoUrl: instalacao.logoUrl,
                })}
              />
            </div>
          ),
          clientes: clientesDaTela,
          indicacoes: (
            <IndicacoesDaCobranca
              indicacoes={indicacoes}
              repasses={repasses}
              hoje={hoje}
              competenciaAtual={hoje.slice(0, 7)}
              base={env.NEXT_PUBLIC_APP_URL ?? ""}
              idioma={idioma}
              percentualDeComissao={percentualDeComissao}
            />
          ),
        }}
      />
    </div>
  );
}
