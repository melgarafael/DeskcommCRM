/**
 * PAINEL COMERCIAL — um dashboard só, ligado ao funil: marketing + inside sales.
 *
 * Capacidade da organização `painel_comercial` (desligada = 404, no layout).
 * Abas: Visão geral · Funil · Origem · Ligações · Disparos · Roleta · Ranking
 * (e Configuração, para a gestão). Filtros globais: período, empreendimento e
 * fonte (tráfego × repescagem).
 *
 * Toda leitura acontece AQUI, no servidor, e o navegador recebe só agregados:
 * nenhum nome de lead, telefone ou corpo do discador. As contas moram em
 * `lib/painel-comercial/*` (puras, testadas); esta página só escolhe o que
 * carregar para a aba aberta e desenha.
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { z } from "zod";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { portaDaAplicacao } from "@/lib/db";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { funisDaOrganizacao, lerConfigDoPainel } from "@/lib/painel-comercial/config-servidor";
import { PESO_LIBERADO } from "@/lib/painel-comercial/config";
import { agregarDisparos, lerDisparos, SEM_ONDA, SEM_REGUA } from "@/lib/painel-comercial/disparos";
import {
  agregarFunil,
  agregarOrigem,
  empreendimentosDisponiveis,
  numerosDoTopo,
  rankingDeCorretores,
  rankingDeQuemMoveu,
  recortar,
  SEM_CORRETOR,
  serieDiaria,
  visitasDoPeriodo,
  GRUPO_SAFIRA,
  type CampoDeOrigem,
  type FiltroDeFonte,
} from "@/lib/painel-comercial/funil";
import { lerBase, nomesDeUsuarios } from "@/lib/painel-comercial/leitura";
import { consultarLigacoes } from "@/lib/painel-comercial/ligacoes";
import { alcancaPapel, PAPEL_DA_CONFIGURACAO } from "@/lib/painel-comercial/porta";
import { estadoDaRoleta, filaDoLeadNoBanco } from "@/lib/painel-comercial/roleta-servidor";
import { periodoDoAtalho } from "@/lib/relatorios/atalhos-de-periodo";
import { fusoDoRelatorio, inicioDoDia, periodoPassaDoTeto, proximoDia } from "@/lib/relatorios/janela";

import { Numero, Secao, Tabela } from "./_components/Blocos";
import { ConfiguracaoDoPainel } from "./_components/ConfiguracaoDoPainel";
import { GraficoDiario } from "./_components/GraficoDiario";
import { RoletaDoPainel } from "./_components/RoletaDoPainel";

export const metadata = { title: "Painel comercial" };
export const dynamic = "force-dynamic";

const ABAS = ["visao", "funil", "origem", "ligacoes", "disparos", "roleta", "ranking", "config"] as const;
type Aba = (typeof ABAS)[number];
const ROTULO_DA_ABA: Record<Aba, string> = {
  visao: "Visão geral",
  funil: "Funil",
  origem: "Origem",
  ligacoes: "Ligações",
  disparos: "Disparos",
  roleta: "Roleta",
  ranking: "Ranking",
  config: "Configuração",
};
const ROTULO_DA_FONTE: Record<FiltroDeFonte, string> = {
  todas: "Todas as fontes",
  trafego: "Tráfego e mídia",
  repescagem: "Repescagem e base",
};
const ROTULO_DO_CAMPO: Record<CampoDeOrigem, string> = {
  cluster_origem: "Cluster de origem",
  interesse_inicial: "Interesse inicial",
  utm_source: "Fonte (UTM)",
  utm_campaign: "Campanha",
  conjunto: "Conjunto",
  utm_content: "Criativo",
  utm_term: "Termo (UTM)",
  publico: "Público (investidor × moradia)",
};

const FUSO_PADRAO = "America/Sao_Paulo";
const base = "/app/analise/comercial";
const campo = "rounded-md border bg-background px-3 py-2 text-sm";

const filtrosSchema = z
  .object({
    de: z.iso.date(),
    ate: z.iso.date(),
  })
  .refine(({ de, ate }) => de >= "1900-01-01" && ate <= "9998-12-31" && de <= ate && !periodoPassaDoTeto(de, ate));

function um(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export default async function PainelComercial({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const db = portaDaAplicacao();
  const config = await lerConfigDoPainel(db, org.orgId);
  if (!alcancaPapel(org.role, config.papel_minimo)) redirect("/403");
  const podeConfigurar = alcancaPapel(org.role, PAPEL_DA_CONFIGURACAO);

  const params = await searchParams;
  const aba: Aba = (ABAS as readonly string[]).includes(um(params.aba) ?? "") ? (um(params.aba) as Aba) : "visao";
  const fuso = fusoDoRelatorio(org.timezone ?? FUSO_PADRAO);
  const agora = new Date();
  const atalho = um(params.atalho);
  const padrao = periodoDoAtalho(atalho === "hoje" || atalho === "7d" ? atalho : "mes", agora, fuso);
  const lido = filtrosSchema.safeParse({ de: um(params.de) ?? padrao.de, ate: um(params.ate) ?? padrao.ate });
  const { de, ate } = lido.success && !atalho ? lido.data : padrao;
  const fonte: FiltroDeFonte = (["trafego", "repescagem"] as const).find((f) => f === um(params.fonte)) ?? "todas";
  const empreendimento = um(params.emp) ?? "todos";
  const janela = { inicio: inicioDoDia(de, fuso), fim: inicioDoDia(proximoDia(ate), fuso) };

  const tag = tagDeIdioma(user.idioma);
  const n = new Intl.NumberFormat(tag);
  const pct = (v: number | null) => (v === null ? "—" : `${n.format(Math.round(v * 1000) / 10)}%`);
  const dias = (v: number | null) => (v === null ? "—" : `${n.format(Math.round(v * 10) / 10)} d`);
  const dataHora = new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short", timeZone: fuso });
  const destino = (mudar: Record<string, string>) =>
    `${base}?${new URLSearchParams({ aba, de, ate, emp: empreendimento, fonte, ...mudar })}`;

  let conteudo: ReactNode = null;
  const empreendimentos: { id: string; nome: string }[] = [];
  // O JSX fica fora do try (react-hooks/error-boundaries): o try só cerca a leitura.
  const montar = async (): Promise<ReactNode> => {
    const precisaDaBase = aba === "visao" || aba === "funil" || aba === "origem" || aba === "ranking";
    const dadosBase = precisaDaBase ? await lerBase(db, org.orgId, janela) : null;
    if (dadosBase) empreendimentos.push(...empreendimentosDisponiveis(dadosBase));
    const recorte = dadosBase ? recortar(dadosBase, config, { empreendimento, fonte }, janela) : null;
    const visitas = recorte ? visitasDoPeriodo(recorte, config) : [];
    const nomeDoEmp = (id: string, nome: string) => (id === GRUPO_SAFIRA ? t("Safira (base antiga)") : nome);

    if (aba === "visao" && dadosBase && recorte) {
      const [topo, ligacoes, disparos] = [
        numerosDoTopo(recorte, visitas, janela),
        await consultarLigacoes(db, org.orgId, config.campanhas_3c, janela, fuso),
        agregarDisparos(await lerDisparos(db, org.orgId, janela), config.disparos),
      ];
      const serie = new Map(serieDiaria(recorte, visitas, janela, fuso).map((d) => [d.dia, { ...d, conversas: 0 }]));
      for (const d of ligacoes.por_dia) {
        const atual = serie.get(d.dia) ?? { dia: d.dia, leads_novos: 0, visitas_agendadas: 0, conversas: 0 };
        atual.conversas = d.conversas;
        serie.set(d.dia, atual);
      }
      const funil = agregarFunil(dadosBase, recorte, janela, agora);
      return (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
            <Numero rotulo={t("Leads novos · tráfego")} valor={n.format(topo.leads_trafego)} />
            <Numero rotulo={t("Leads novos · repescagem")} valor={n.format(topo.leads_repescagem)} />
            <Numero rotulo={t("Conversas da SDR")} valor={n.format(ligacoes.conversas)} />
            <Numero rotulo={t("Conexões")} valor={n.format(ligacoes.conexoes)} dica={pct(ligacoes.taxa_de_conexao)} />
            <Numero rotulo={t("Visitas agendadas")} valor={n.format(topo.visitas_agendadas)} />
            <Numero rotulo={t("Visitas realizadas")} valor={n.format(topo.visitas_realizadas)} />
            <Numero rotulo={t("Disparos respondidos")} valor={n.format(disparos.respondidos)} dica={pct(disparos.taxa_de_resposta)} />
          </div>
          <Secao titulo={t("Por dia")} nota={fuso}>
            <GraficoDiario
              dados={[...serie.values()].sort((a, b) => a.dia.localeCompare(b.dia))}
              series={[
                { chave: "leads_novos", rotulo: t("Leads novos") },
                { chave: "conversas", rotulo: t("Conversas da SDR") },
                { chave: "visitas_agendadas", rotulo: t("Visitas agendadas") },
              ]}
            />
          </Secao>
          {funil.map((f) => (
            <Secao key={f.id} titulo={`${t("Funil")} · ${nomeDoEmp(f.id, f.nome)}`} nota={`${n.format(f.abertos)} ${t("abertos")}`}>
              <Tabela
                colunas={[t("Etapa"), t("Agora"), t("Entradas no período")]}
                linhas={f.etapas.map((e) => [e.nome, n.format(e.atuais), n.format(e.entradas)])}
                vazio={t("Nenhuma etapa.")}
              />
            </Secao>
          ))}
        </>
      );
    }

    if (aba === "funil" && dadosBase && recorte) {
      const funil = agregarFunil(dadosBase, recorte, janela, agora);
      return funil.length ? (
        funil.map((f) => (
          <div key={f.id} className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{nomeDoEmp(f.id, f.nome)}</h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
              <Numero rotulo={t("Abertos")} valor={n.format(f.abertos)} />
              <Numero rotulo={t("Tempo parado (mediana)")} valor={dias(f.parado.mediana_dias)} />
              {f.parado.faixas.map((x) => (
                <Numero key={x.faixa} rotulo={`${t("Parados")} ${x.faixa}`} valor={n.format(x.total)} />
              ))}
            </div>
            <Secao titulo={t("Avanço por etapa")} nota={t("Conversão = dos que entraram na etapa anterior no período, quantos entraram nesta.")}>
              <Tabela
                colunas={[t("Etapa"), t("Agora"), t("Entradas no período"), t("Conversão da anterior"), t("Parado (mediana)")]}
                linhas={f.etapas.map((e) => [e.nome, n.format(e.atuais), n.format(e.entradas), pct(e.conversao), dias(e.mediana_parado_dias)])}
                vazio={t("Nenhuma etapa.")}
              />
            </Secao>
            <div className="grid gap-3 lg:grid-cols-2">
              <Secao titulo={t("Perdidos por motivo")} nota={t("Sem os perdidos da migração entre funis.")}>
                <Tabela colunas={[t("Motivo"), t("Leads")]} linhas={f.perdidos.map((p) => [p.motivo, n.format(p.total)])} vazio={t("Nenhum perdido no período.")} />
              </Secao>
              <Secao titulo={t("Perdidos por etapa de saída")}>
                <Tabela colunas={[t("Etapa"), t("Leads")]} linhas={f.perdidos_por_etapa.map((p) => [p.etapa, n.format(p.total)])} vazio={t("Nenhum perdido no período.")} />
              </Secao>
            </div>
          </div>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">{t("Nenhum lead neste filtro.")}</p>
      );
    }

    if (aba === "origem" && recorte) {
      const origem = agregarOrigem(recorte, visitas, janela);
      const rotuloDaCategoria = (v: string) =>
        v === "trafego" ? t("Tráfego e mídia") : v === "repescagem" ? t("Repescagem e base") : v;
      const linhas = (ls: typeof origem.por_fonte, rotulo: (v: string) => string = (v) => v) =>
        ls.map((l) => [rotulo(l.valor), n.format(l.leads_novos), n.format(l.visitas_agendadas), n.format(l.visitas_realizadas)]);
      const colunas = [t("Origem"), t("Leads novos"), t("Visitas agendadas"), t("Visitas realizadas")];
      return (
        <>
          <p className="text-sm text-muted-foreground">
            {t("Visitas contam pela entrada na etapa no período, de qualquer lead daquela origem — não só dos leads novos.")}
          </p>
          <div className="grid gap-3 lg:grid-cols-2">
            <Secao titulo={t("Tráfego × repescagem")}>
              <Tabela colunas={colunas} linhas={linhas(origem.por_categoria, rotuloDaCategoria)} vazio={t("Nenhum lead neste filtro.")} />
            </Secao>
            <Secao titulo={t("Por fonte de entrada")}>
              <Tabela colunas={colunas} linhas={linhas(origem.por_fonte)} vazio={t("Nenhum lead neste filtro.")} />
            </Secao>
            {origem.campos.map((c) => (
              <Secao key={c.campo} titulo={t(ROTULO_DO_CAMPO[c.campo])} nota={c.com_dado ? undefined : t("aguardando dado")}>
                {c.com_dado ? (
                  <Tabela colunas={colunas} linhas={linhas(c.linhas)} vazio={t("Nenhum lead neste filtro.")} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("Aguardando dado: nenhum lead tem este campo ainda. A quebra aparece sozinha quando o rastreio começar.")}
                  </p>
                )}
              </Secao>
            ))}
          </div>
        </>
      );
    }

    if (aba === "ligacoes") {
      const l = await consultarLigacoes(db, org.orgId, config.campanhas_3c, janela, fuso);
      return (
        <>
          <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            {t("Os dados de ligações dependem da retenção do log de webhooks: depois do prazo de retenção, o conteúdo das ligações antigas some e elas deixam de contar.")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("Campanhas do discador contadas:")} {config.campanhas_3c.join(", ") || "—"} · {t("Os filtros de empreendimento e fonte não se aplicam às ligações.")}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <Numero rotulo={t("Tentativas")} valor={n.format(l.tentativas)} />
            <Numero rotulo={t("Conversas da SDR")} valor={n.format(l.conversas)} dica={t("com agente e tempo falado")} />
            <Numero rotulo={t("Minutos falados")} valor={n.format(l.minutos)} />
            <Numero rotulo={t("Conexões")} valor={n.format(l.conexoes)} />
            <Numero rotulo={t("Taxa de conexão")} valor={pct(l.taxa_de_conexao)} />
            <Numero rotulo={t("Contatos únicos discados")} valor={n.format(l.contatos_unicos)} />
          </div>
          <Secao titulo={t("Por dia")} nota={fuso}>
            <GraficoDiario
              dados={l.por_dia}
              series={[
                { chave: "tentativas", rotulo: t("Tentativas") },
                { chave: "conversas", rotulo: t("Conversas da SDR") },
                { chave: "conexoes", rotulo: t("Conexões") },
              ]}
            />
          </Secao>
          <Secao titulo={t("Por agente")}>
            <Tabela
              colunas={[t("Agente"), t("Tentativas"), t("Conversas"), t("Minutos"), t("Conexões"), t("Taxa")]}
              linhas={l.por_agente.map((a) => [a.agente, n.format(a.tentativas), n.format(a.conversas), n.format(a.minutos), n.format(a.conexoes), pct(a.taxa)])}
              vazio={t("Nenhuma ligação com agente no período.")}
            />
          </Secao>
          <div className="grid gap-3 lg:grid-cols-3">
            <Secao titulo={t("Por campanha")}>
              <Tabela
                colunas={[t("Campanha"), t("Tentativas"), t("Conversas"), t("Minutos")]}
                linhas={l.por_campanha.map((c) => [c.campanha, n.format(c.tentativas), n.format(c.conversas), n.format(c.minutos)])}
                vazio={t("Nenhuma ligação no período.")}
              />
            </Secao>
            <Secao titulo={t("Tabulações")}>
              <Tabela colunas={[t("Tabulação"), t("Ligações")]} linhas={l.tabulacoes.map((x) => [x.nome, n.format(x.total)])} vazio={t("Nenhuma ligação no período.")} />
            </Secao>
            <Secao titulo={t("Motivos de desligamento")}>
              <Tabela colunas={[t("Motivo"), t("Ligações")]} linhas={l.desligamentos.map((x) => [x.nome, n.format(x.total)])} vazio={t("Nenhuma ligação no período.")} />
            </Secao>
          </div>
        </>
      );
    }

    if (aba === "disparos") {
      const d = agregarDisparos(await lerDisparos(db, org.orgId, janela), config.disparos);
      const linhas = (ls: typeof d.por_regua) =>
        ls.map((x) => [
          x.valor === SEM_REGUA ? t("sem régua") : x.valor === SEM_ONDA ? t("sem onda") : x.valor,
          n.format(x.enviados),
          n.format(x.entregues),
          n.format(x.lidos),
          n.format(x.respondidos),
          pct(x.taxa_de_resposta),
        ]);
      const colunas = (primeira: string) => [primeira, t("Enviados"), t("Entregues"), t("Lidos"), t("Respostas"), t("Taxa de resposta")];
      return (
        <>
          <p className="text-xs text-muted-foreground">
            {t("Fonte: as Campanhas de WhatsApp. Régua e onda saem do nome da campanha, pelos prefixos")} “{config.disparos.prefixo_regua}” · “{config.disparos.prefixo_onda}”.
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <Numero rotulo={t("Enviados")} valor={n.format(d.enviados)} />
            <Numero rotulo={t("Entregues")} valor={n.format(d.entregues)} />
            <Numero rotulo={t("Lidos")} valor={n.format(d.lidos)} />
            <Numero rotulo={t("Respostas")} valor={n.format(d.respondidos)} />
            <Numero rotulo={t("Taxa de resposta")} valor={pct(d.taxa_de_resposta)} />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <Secao titulo={t("Por régua")}>
              <Tabela colunas={colunas(t("Régua"))} linhas={linhas(d.por_regua)} vazio={t("Nenhum disparo no período.")} />
            </Secao>
            <Secao titulo={t("Por onda")}>
              <Tabela colunas={colunas(t("Onda"))} linhas={linhas(d.por_onda)} vazio={t("Nenhum disparo no período.")} />
            </Secao>
          </div>
          <Secao titulo={t("Por campanha")}>
            <Tabela colunas={colunas(t("Campanha"))} linhas={linhas(d.por_campanha)} vazio={t("Nenhum disparo no período.")} />
          </Secao>
        </>
      );
    }

    if (aba === "ranking" && recorte) {
      const corretores = rankingDeCorretores(visitas, dadosBase?.atribuicoes ?? []);
      const quemMoveu = rankingDeQuemMoveu(visitas);
      const nomes = await nomesDeUsuarios(db, org.orgId, quemMoveu.map((r) => r.nome).filter((x) => x !== "—"));
      const ligacoes = await consultarLigacoes(db, org.orgId, config.campanhas_3c, janela, fuso);
      return (
        <>
          <Secao titulo={t("Corretores")} nota={t("Pelo corretor da roleta vigente na data de cada visita.")}>
            <Tabela
              colunas={[t("Corretor"), t("Visitas agendadas"), t("Visitas realizadas")]}
              linhas={corretores.map((r) => [r.nome === SEM_CORRETOR ? t("sem corretor") : r.nome, n.format(r.visitas_agendadas), n.format(r.visitas_realizadas)])}
              vazio={t("Nenhuma visita no período.")}
            />
          </Secao>
          <div className="grid gap-3 lg:grid-cols-2">
            <Secao titulo={t("SDR no discador")}>
              <Tabela
                colunas={[t("Agente"), t("Conversas"), t("Conexões"), t("Taxa")]}
                linhas={ligacoes.por_agente.map((a) => [a.agente, n.format(a.conversas), n.format(a.conexoes), pct(a.taxa)])}
                vazio={t("Nenhuma ligação com agente no período.")}
              />
            </Secao>
            <Secao titulo={t("Visitas por quem moveu o lead")}>
              <Tabela
                colunas={[t("Pessoa"), t("Visitas agendadas"), t("Visitas realizadas")]}
                linhas={quemMoveu.map((r) => [nomes.get(r.nome) ?? (r.nome === "—" ? t("Sistema") : "—"), n.format(r.visitas_agendadas), n.format(r.visitas_realizadas)])}
                vazio={t("Nenhuma visita no período.")}
              />
            </Secao>
          </div>
        </>
      );
    }

    if (aba === "roleta") {
      const estado = await estadoDaRoleta(db, org.orgId, config, agora, fuso);
      const leadId = um(params.lead);
      const lead =
        leadId && z.guid().safeParse(leadId).success
          ? await filaDoLeadNoBanco(db, org.orgId, leadId, config).then((f) => (f ? { id: leadId, ...f } : null))
          : null;
      return (
        <RoletaDoPainel
          estado={estado}
          lead={lead}
          leadPedido={Boolean(leadId)}
          podeConfigurar={podeConfigurar}
          historico={estado.historico.map((h) => ({ ...h, em: dataHora.format(new Date(h.em)) }))}
        />
      );
    }

    if (aba === "config") {
      return podeConfigurar ? (
        <ConfiguracaoDoPainel config={config} funis={await funisDaOrganizacao(db, org.orgId)} pesoLiberado={PESO_LIBERADO} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("Só a gestão configura o painel.")}</p>
      );
    }
    return null;
  };
  let falhou = false;
  try {
    conteudo = await montar();
  } catch (erro) {
    falhou = true;
    logger.error("painel_comercial.leitura_falhou", {
      organization_id: org.orgId,
      aba,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
  if (falhou) {
    conteudo = <p role="alert">{t("Não foi possível carregar o painel. Tente novamente.")}</p>;
  }

  const abasVisiveis = ABAS.filter((a) => a !== "config" || podeConfigurar);
  const filtraPeriodo = aba !== "roleta" && aba !== "config";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 pb-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Painel comercial")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Funil, origem, ligações, disparos e roleta de corretores, num lugar só.")}
        </p>
      </header>

      <nav aria-label={t("Abas do painel")} className="flex flex-wrap gap-1 border-b">
        {abasVisiveis.map((a) => (
          <Link
            key={a}
            href={destino({ aba: a })}
            aria-current={a === aba ? "page" : undefined}
            className={`rounded-t-md px-3 py-2 text-sm ${a === aba ? "border-b-2 border-primary font-medium" : "text-muted-foreground hover:text-foreground"}`}
          >
            {t(ROTULO_DA_ABA[a])}
          </Link>
        ))}
      </nav>

      {filtraPeriodo ? (
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="aba" value={aba} />
          <label className="grid gap-1 text-xs font-medium">
            {t("De")}
            <input className={campo} required type="date" name="de" defaultValue={de} />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Até")}
            <input className={campo} required type="date" name="ate" defaultValue={ate} />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Empreendimento")}
            <select className={campo} name="emp" defaultValue={empreendimento}>
              <option value="todos">{t("Todos")}</option>
              {empreendimentos.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.id === GRUPO_SAFIRA ? t("Safira (base antiga)") : e.nome}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Fonte")}
            <select className={campo} name="fonte" defaultValue={fonte}>
              {(Object.keys(ROTULO_DA_FONTE) as FiltroDeFonte[]).map((f) => (
                <option key={f} value={f}>
                  {t(ROTULO_DA_FONTE[f])}
                </option>
              ))}
            </select>
          </label>
          <button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
            {t("Aplicar")}
          </button>
          <span className="flex gap-2 text-sm">
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "hoje", emp: empreendimento, fonte })}`}>{t("Hoje")}</Link>
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "7d", emp: empreendimento, fonte })}`}>{t("7 dias")}</Link>
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "mes", emp: empreendimento, fonte })}`}>{t("Este mês")}</Link>
          </span>
        </form>
      ) : null}

      {conteudo}
    </div>
  );
}
