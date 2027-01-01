"use client";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { interpolarTexto } from "@/lib/assistente-gerencial/textos";
import { useT } from "@/hooks/i18n/useT";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiClient } from "@/lib/api/client";
import type { BlocoStudio } from "@/lib/assistente-gerencial/studio/blocos";
import type { ResumoGerencial } from "@/lib/assistente-gerencial/metricas";
import type { ContaDeAnuncio, LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";
import { useMapaSessao } from "./MapaSessao";

const ROTULOS_STATUS_PLANO = {
  planejado: "Planejado",
  em_andamento: "Em andamento",
  concluido: "Concluído",
} as const;
const ROTULOS_PRIORIDADE_PLANO = { baixa: "Baixa", normal: "Normal", alta: "Alta" } as const;

type Conteudo = { bloco: BlocoStudio; id: string };
type Oportunidade = {
  id: string;
  title: string;
  status: string;
  stage_id: string;
  updated_at: string;
};

function BlocoCrm({ bloco }: Conteudo) {
  const { sessao } = useMapaSessao();
  const headers = { "X-Editor-Org": sessao.organizacao, "X-Editor-User": sessao.usuario };
  const t = useT();
  const idioma = useIdioma();
  const [dados, setDados] = useState<ResumoGerencial | Oportunidade[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [consultadoEm, setConsultadoEm] = useState<string | null>(null);
  if (bloco.tipo !== "indicadores" && bloco.tipo !== "oportunidades") return null;
  async function consultar() {
    if (bloco.tipo !== "indicadores" && bloco.tipo !== "oportunidades") return;
    setOcupado(true);
    setErro(null);
    const qs = new URLSearchParams({ tipo: bloco.tipo, periodo: String(bloco.periodo) });
    if (bloco.tipo === "oportunidades") {
      qs.set("status", bloco.status);
      if (bloco.etapaId) qs.set("etapa_id", bloco.etapaId);
      if (bloco.responsavelId) qs.set("responsavel_id", bloco.responsavelId);
      if (bloco.semAtualizacaoDias)
        qs.set("sem_atualizacao_dias", String(bloco.semAtualizacaoDias));
    }
    try {
      if (bloco.tipo === "indicadores") {
        const resposta = await apiClient.get<{ data: ResumoGerencial }>(
          `/api/v1/assistente-gerencial/studio?${qs}`,
          { headers },
        );
        setDados(resposta.data);
        setConsultadoEm(resposta.data.gerado_em);
      } else {
        const resposta = await apiClient.get<{
          data: { oportunidades: Oportunidade[]; consultado_em: string };
        }>(`/api/v1/assistente-gerencial/studio?${qs}`, { headers });
        setDados(resposta.data.oportunidades);
        setConsultadoEm(resposta.data.consultado_em);
      }
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível consultar os dados."));
    } finally {
      setOcupado(false);
    }
  }
  const valor =
    bloco.tipo === "indicadores" && dados && !Array.isArray(dados) ? dados[bloco.metrica] : null;
  const resumo = bloco.tipo === "indicadores" && dados && !Array.isArray(dados) ? dados : null;
  return (
    <div className="nodrag nowheel mt-2 space-y-2 text-left text-xs text-text-muted">
      <p>
        {interpolarTexto(t("Oportunidades criadas nos últimos {dias} dias."), {
          dias: bloco.periodo,
        })}
      </p>
      {valor !== null && <strong className="block text-2xl text-text">{valor}</strong>}
      {resumo && (
        <div
          className="space-y-1.5"
          role="img"
          aria-label={interpolarTexto(
            t(
              "Distribuição das {total} oportunidades: {abertas} abertas, {ganhas} ganhas, {perdidas} perdidas.",
            ),
            {
              total: resumo.total,
              abertas: resumo.abertos,
              ganhas: resumo.ganhos,
              perdidas: resumo.perdidos,
            },
          )}
        >
          {(
            [
              [t("Abertas"), resumo.abertos, "bg-accent"],
              [t("Ganhas"), resumo.ganhos, "bg-success"],
              [t("Perdidas"), resumo.perdidos, "bg-error"],
            ] as const
          ).map(([nome, quantidade, cor]) => (
            <div key={nome} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-1.5">
              <span>{nome}</span>
              <div className="h-2 overflow-hidden rounded-full bg-surface-elevated">
                <div
                  className={`h-full rounded-full ${cor}`}
                  style={{ width: `${resumo.total ? (quantidade / resumo.total) * 100 : 0}%` }}
                />
              </div>
              <span>{quantidade}</span>
            </div>
          ))}
        </div>
      )}
      {Array.isArray(dados) &&
        (dados.length ? (
          <ul className="max-h-32 space-y-1 overflow-y-auto">
            {dados.map((lead) => (
              <li key={lead.id}>
                <Link
                  className="text-accent underline"
                  href={`/app/leads/${lead.id}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  {lead.title}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("Nenhuma oportunidade neste filtro.")}</p>
        ))}
      {erro && (
        <p role="alert" className="text-error-fg">
          {erro}
        </p>
      )}
      {consultadoEm && (
        <p>
          {interpolarTexto(t("Consultado em {data}."), {
            data: new Date(consultadoEm).toLocaleString(idioma),
          })}
          {t(". Os dados não são atualizados automaticamente.")}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={ocupado}
        onClick={(e) => {
          e.stopPropagation();
          void consultar();
        }}
      >
        {ocupado ? t("Consultando...") : dados ? t("Atualizar") : t("Consultar CRM")}
      </Button>
    </div>
  );
}

function BlocoMeta({ bloco, id }: Conteudo) {
  const t = useT();
  const idioma = useIdioma();
  const mapa = useMapaSessao();
  const [contas, setContas] = useState<ContaDeAnuncio[]>([]);
  const [contaPadrao, setContaPadrao] = useState<string | null>(null);
  const [campanhas, setCampanhas] = useState<LinhaDeCampanha[] | null>(null);
  const [leitura, setLeitura] = useState<{ periodo: number; contaId: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [consultadoEm, setConsultadoEm] = useState<string | null>(null);
  if (bloco.tipo !== "meta_ads") return null;
  async function consultar() {
    if (bloco.tipo !== "meta_ads") return;
    setOcupado(true);
    setErro(null);
    try {
      const lista = await apiClient.get<{
        data: { contas: ContaDeAnuncio[]; conta_padrao: string | null };
      }>("/api/v1/ads/meta/accounts");
      setContas(lista.data.contas);
      setContaPadrao(lista.data.conta_padrao);
      const conta =
        bloco.contaId ??
        lista.data.conta_padrao ??
        lista.data.contas.find((c) => c.status === 1)?.id;
      if (!conta) {
        setErro(t("Nenhuma conta de anúncios ativa está disponível."));
        return;
      }
      const fim = new Date(Date.now() - 86400000);
      const inicio = new Date(fim.getTime() - (bloco.periodo - 1) * 86400000);
      const qs = new URLSearchParams({
        account_id: conta,
        from: inicio.toISOString().slice(0, 10),
        to: fim.toISOString().slice(0, 10),
      });
      const resposta = await apiClient.get<{
        data: { campanhas: LinhaDeCampanha[]; avisos: string[] };
      }>(`/api/v1/ads/meta/campaigns?${qs}`, { timeoutMs: 45_000 });
      setCampanhas(resposta.data.campanhas);
      setLeitura({ periodo: bloco.periodo, contaId: conta });
      setConsultadoEm(new Date().toISOString());
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível ler a conta Meta Ads."));
    } finally {
      setOcupado(false);
    }
  }
  const contaSelecionada =
    bloco.contaId ?? contaPadrao ?? contas.find((c) => c.status === 1)?.id ?? contas[0]?.id;
  const campanhasVisiveis =
    leitura?.periodo === bloco.periodo && leitura.contaId === contaSelecionada ? campanhas : null;
  return (
    <div className="nodrag nowheel mt-2 space-y-2 text-left text-xs text-text-muted">
      <p>
        {interpolarTexto(t("Campanhas dos últimos {dias} dias, até ontem. Leitura sob demanda."), {
          dias: bloco.periodo,
        })}
      </p>
      {contas.length > 1 && contaSelecionada && (
        <Select
          value={contaSelecionada}
          onValueChange={(valor) => {
            mapa.atualizarTopico(id, {
              bloco: { ...bloco, contaId: valor, campanhaId: undefined },
            });
            setCampanhas(null);
          }}
        >
          <SelectTrigger aria-label={t("Conta Meta Ads")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {contas.map((conta) => (
              <SelectItem key={conta.id} value={conta.id}>
                {conta.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {campanhasVisiveis && (
        <p>
          {interpolarTexto(t("{quantidade} campanha(s) retornada(s)."), {
            quantidade: campanhasVisiveis.length,
          })}
        </p>
      )}
      {campanhasVisiveis && (
        <Select
          value={bloco.campanhaId ?? "todas"}
          onValueChange={(valor) =>
            mapa.atualizarTopico(id, {
              bloco: { ...bloco, campanhaId: valor === "todas" ? undefined : valor },
            })
          }
        >
          <SelectTrigger aria-label={t("Campanha Meta Ads")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todas">{t("Todas as campanhas")}</SelectItem>
            {campanhasVisiveis.map((c) => (
              <SelectItem key={c.campanhaId} value={c.campanhaId}>
                {c.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {campanhasVisiveis && (
        <ul className="max-h-24 space-y-1 overflow-y-auto">
          {campanhasVisiveis
            .filter((c) => !bloco.campanhaId || c.campanhaId === bloco.campanhaId)
            .slice(0, 4)
            .map((c) => (
              <li key={c.campanhaId} className="truncate" title={c.nome}>
                {c.nome}:{" "}
                {c.gasto === null
                  ? t("gasto indisponível")
                  : `${c.gasto.toFixed(2)} ${contas.find((conta) => conta.id === contaSelecionada)?.moeda ?? t("na moeda da conta")}`}
              </li>
            ))}
        </ul>
      )}
      {erro && (
        <p role="alert" className="text-error-fg">
          {erro}
        </p>
      )}
      {campanhasVisiveis && consultadoEm && (
        <p>
          {interpolarTexto(t("Consultado em {data}."), {
            data: new Date(consultadoEm).toLocaleString(idioma),
          })}
          {t(". Atualize para ver dados recentes.")}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={ocupado}
        onClick={(e) => {
          e.stopPropagation();
          void consultar();
        }}
      >
        {ocupado ? t("Consultando...") : t("Consultar Meta Ads")}
      </Button>
      <Link href="/app/ads/meta" className="ml-2 underline" onClick={(e) => e.stopPropagation()}>
        {t("Análise completa")}
      </Link>
    </div>
  );
}

function BlocoGoogle() {
  const t = useT();
  return (
    <p className="mt-2 text-left text-xs text-text-muted">
      {t(
        "A conexão de conversões do Google Ads existe, mas este CRM ainda não oferece leitura de campanhas para o Studio. Nenhum resultado é exibido.",
      )}
    </p>
  );
}

function BlocoPlano({ bloco }: Conteudo) {
  const t = useT();
  if (bloco.tipo !== "plano") return null;
  return (
    <div className="mt-2 text-left text-xs text-text-muted">
      <p>{bloco.objetivo}</p>
      <p className="mt-1">
        {t(ROTULOS_STATUS_PLANO[bloco.status])}
        {" · "}
        {interpolarTexto(t("prioridade {prioridade}"), {
          prioridade: t(ROTULOS_PRIORIDADE_PLANO[bloco.prioridade]),
        })}
        {bloco.responsavel ? ` · ${bloco.responsavel}` : ""}
        {bloco.prazo ? ` · ${interpolarTexto(t("até {data}"), { data: bloco.prazo })}` : ""}
      </p>
      {bloco.etapas.length ? (
        <ol className="mt-1 list-inside list-decimal space-y-1">
          {bloco.etapas.map((etapa, i) => (
            <li key={`${i}-${etapa}`}>{etapa}</li>
          ))}
        </ol>
      ) : (
        <p className="mt-1">{t("Adicione etapas no painel de configuração.")}</p>
      )}
      <p className="mt-2">{t("Salvo com o espaço · não cria tarefas no CRM")}</p>
    </div>
  );
}

const componentes = {
  indicadores: BlocoCrm,
  oportunidades: BlocoCrm,
  meta_ads: BlocoMeta,
  google_ads: BlocoGoogle,
  plano: BlocoPlano,
} as const;

export function ConteudoBlocoStudio({ bloco, id }: Conteudo) {
  const Componente = componentes[bloco.tipo] as (props: Conteudo) => React.JSX.Element | null;
  return (
    <Componente
      key={bloco.tipo === "meta_ads" ? id : JSON.stringify(bloco)}
      bloco={bloco}
      id={id}
    />
  );
}
