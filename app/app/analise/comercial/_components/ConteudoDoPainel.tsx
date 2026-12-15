/**
 * O MIOLO DO PAINEL COMERCIAL (servidor) — o mesmo para a tela logada
 * (`app/app/analise/comercial/page.tsx`) e para o link público da TV
 * (`app/painel/[chave]/page.tsx`).
 *
 * Toda consulta vai pelo pool do servidor (sem RLS) e recebe `organizationId`
 * EXPLÍCITO: na tela logada, a organização da sessão; no link público, a da
 * linha cujo hash bate com a chave. Nenhuma leitura daqui depende de sessão.
 *
 * Modo público (`publico: true`): só as abas de `ABAS_PUBLICAS` (sem Roleta,
 * que tem botões e histórico por lead com motivo em texto livre, e sem
 * Configuração), e no ranking o nome de quem moveu o lead nunca cai para o
 * e-mail. O resto já é agregado: nenhum nome de lead, telefone ou e-mail.
 */
import type { ReactNode } from "react";
import { z } from "zod";

import type { Db } from "@/lib/db";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { funisDaOrganizacao } from "@/lib/painel-comercial/config-servidor";
import { PESO_LIBERADO, type ConfigDoPainel } from "@/lib/painel-comercial/config";
import { dbDoPainel } from "@/lib/painel-comercial/cache";
import { agregarDisparos, SEM_ONDA, SEM_REGUA } from "@/lib/painel-comercial/disparos";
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
  type JanelaDoPainel,
} from "@/lib/painel-comercial/funil";
import { baseDoPainel, disparosDoPainel, ligacoesDoPainel, nomesDoPainel } from "@/lib/painel-comercial/leituras-do-painel";
import { estadoDaRoleta, filaDoLeadNoBanco } from "@/lib/painel-comercial/roleta-servidor";
import { periodoDoAtalho } from "@/lib/relatorios/atalhos-de-periodo";
import { fusoDoRelatorio, inicioDoDia, periodoPassaDoTeto, proximoDia } from "@/lib/relatorios/janela";

import { Numero, Secao, Tabela } from "./Blocos";
import { ConfiguracaoDoPainel } from "./ConfiguracaoDoPainel";
import { GraficoDiario } from "./GraficoDiario";
import { RoletaDoPainel } from "./RoletaDoPainel";

export const ABAS = ["visao", "funil", "origem", "ligacoes", "disparos", "roleta", "ranking", "config"] as const;
export type Aba = (typeof ABAS)[number];
/** O que o link público mostra. Roleta e Configuração ficam de fora. */
export const ABAS_PUBLICAS = ["visao", "funil", "origem", "ligacoes", "disparos", "ranking"] as const satisfies readonly Aba[];

export const ROTULO_DA_ABA: Record<Aba, string> = {
  visao: "Visão geral",
  funil: "Funil",
  origem: "Origem",
  ligacoes: "Ligações",
  disparos: "Disparos",
  roleta: "Roleta",
  ranking: "Ranking",
  config: "Configuração",
};
export const ROTULO_DA_FONTE: Record<FiltroDeFonte, string> = {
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

const filtrosSchema = z
  .object({
    de: z.iso.date(),
    ate: z.iso.date(),
  })
  .refine(({ de, ate }) => de >= "1900-01-01" && ate <= "9998-12-31" && de <= ate && !periodoPassaDoTeto(de, ate));

export type ParametrosDaUrl = Record<string, string | string[] | undefined>;

export function um(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export interface FiltrosDoPainel {
  aba: Aba;
  de: string;
  ate: string;
  fonte: FiltroDeFonte;
  empreendimento: string;
  fuso: string;
  janela: JanelaDoPainel;
}

/**
 * Os filtros da URL: aba (só entre `abas`), período (atalho `hoje`/`7d`/`mes`
 * ou `de`/`ate`; padrão = este mês), fonte e empreendimento. O mesmo para as
 * duas rotas; a pública passa `ABAS_PUBLICAS`.
 */
export function filtrosDoPainel(
  params: ParametrosDaUrl,
  { timezone, agora, abas }: { timezone: string | null; agora: Date; abas: readonly Aba[] },
): FiltrosDoPainel {
  const pedida = um(params.aba) ?? "";
  const aba: Aba = (abas as readonly string[]).includes(pedida) ? (pedida as Aba) : "visao";
  const fuso = fusoDoRelatorio(timezone ?? FUSO_PADRAO);
  const atalho = um(params.atalho);
  const padrao = periodoDoAtalho(atalho === "hoje" || atalho === "7d" ? atalho : "mes", agora, fuso);
  const lido = filtrosSchema.safeParse({ de: um(params.de) ?? padrao.de, ate: um(params.ate) ?? padrao.ate });
  const { de, ate } = lido.success && !atalho ? lido.data : padrao;
  const fonte: FiltroDeFonte = (["trafego", "repescagem"] as const).find((f) => f === um(params.fonte)) ?? "todas";
  const empreendimento = um(params.emp) ?? "todos";
  const janela = { inicio: inicioDoDia(de, fuso), fim: inicioDoDia(proximoDia(ate), fuso) };
  return { aba, de, ate, fonte, empreendimento, fuso, janela };
}

export interface EntradaDoConteudo {
  db: Db;
  organizationId: string;
  config: ConfigDoPainel;
  filtros: FiltrosDoPainel;
  agora: Date;
  idioma: Idioma;
  /** Link público: só leitura, sem Roleta/Configuração, sem e-mail no ranking. */
  publico: boolean;
  /** Só na tela logada. */
  podeConfigurar?: boolean;
  /** Só na tela logada: `?lead=` da aba Roleta. */
  leadId?: string;
  /** Só na tela logada (aba Configuração): admin da área, o único que gera o link para TV. */
  podeGerarLink?: boolean;
  /** Só na tela logada (aba Configuração): desde quando há link público ativo. */
  linkPublicoDesde?: string | null;
}

export interface ConteudoDoPainel {
  conteudo: ReactNode;
  empreendimentos: { id: string; nome: string }[];
}

export async function montarConteudoDoPainel(entrada: EntradaDoConteudo): Promise<ConteudoDoPainel> {
  const { organizationId, config, filtros, agora, idioma, publico } = entrada;
  // Toda consulta daqui espera vaga no semáforo do painel (`cache.ts`); as
  // leituras pesadas também passam pelo cache por organização + entradas.
  const db = dbDoPainel(entrada.db);
  const podeConfigurar = !publico && entrada.podeConfigurar === true;
  const { aba, fonte, empreendimento, fuso, janela } = filtros;
  const t = (texto: string) => traduzir(texto, idioma);
  const tag = tagDeIdioma(idioma);
  const n = new Intl.NumberFormat(tag);
  const pct = (v: number | null) => (v === null ? "—" : `${n.format(Math.round(v * 1000) / 10)}%`);
  const dias = (v: number | null) => (v === null ? "—" : `${n.format(Math.round(v * 10) / 10)} d`);
  const dataHora = new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short", timeZone: fuso });

  const empreendimentos: { id: string; nome: string }[] = [];
  // O JSX fica fora do try (react-hooks/error-boundaries): o try só cerca a leitura.
  const montar = async (): Promise<ReactNode> => {
    if (publico && !(ABAS_PUBLICAS as readonly Aba[]).includes(aba)) return null;
    const precisaDaBase = aba === "visao" || aba === "funil" || aba === "origem" || aba === "ranking";
    const dadosBase = precisaDaBase ? await baseDoPainel(db, organizationId, janela) : null;
    if (dadosBase) empreendimentos.push(...empreendimentosDisponiveis(dadosBase));
    const recorte = dadosBase ? recortar(dadosBase, config, { empreendimento, fonte }, janela) : null;
    const visitas = recorte ? visitasDoPeriodo(recorte, config) : [];
    const nomeDoEmp = (id: string, nome: string) => (id === GRUPO_SAFIRA ? t("Safira (base antiga)") : nome);

    if (aba === "visao" && dadosBase && recorte) {
      const [topo, ligacoes, disparos] = [
        numerosDoTopo(recorte, visitas, janela),
        await ligacoesDoPainel(db, organizationId, config.campanhas_3c, janela, fuso),
        agregarDisparos(await disparosDoPainel(db, organizationId, janela), config.disparos),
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
      const l = await ligacoesDoPainel(db, organizationId, config.campanhas_3c, janela, fuso);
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
      const d = agregarDisparos(await disparosDoPainel(db, organizationId, janela), config.disparos);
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
      const nomes = await nomesDoPainel(db, organizationId, quemMoveu.map((r) => r.nome).filter((x) => x !== "—"), {
        semEmail: publico,
      });
      const ligacoes = await ligacoesDoPainel(db, organizationId, config.campanhas_3c, janela, fuso);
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
      const estado = await estadoDaRoleta(db, organizationId, config, agora, fuso);
      const leadId = entrada.leadId;
      const lead =
        leadId && z.guid().safeParse(leadId).success
          ? await filaDoLeadNoBanco(db, organizationId, leadId, config).then((f) => (f ? { id: leadId, ...f } : null))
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
        <ConfiguracaoDoPainel
          config={config}
          funis={await funisDaOrganizacao(db, organizationId)}
          pesoLiberado={PESO_LIBERADO}
          podeGerarLink={entrada.podeGerarLink === true}
          linkPublicoDesde={entrada.linkPublicoDesde ?? null}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t("Só a gestão configura o painel.")}</p>
      );
    }
    return null;
  };

  let conteudo: ReactNode = null;
  let falhou = false;
  try {
    conteudo = await montar();
  } catch (erro) {
    falhou = true;
    logger.error("painel_comercial.leitura_falhou", {
      organization_id: organizationId,
      aba,
      publico,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
  if (falhou) {
    conteudo = <p role="alert">{t("Não foi possível carregar o painel. Tente novamente.")}</p>;
  }
  return { conteudo, empreendimentos };
}
