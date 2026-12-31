"use client";

import Link from "next/link";

import { EmptyState } from "@/components/empty/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAvaliacoes, useEnsaios } from "@/hooks/trabalhadores/consultas";
import type { AvaliacaoDoResultado } from "@/lib/trabalhadores/respostas";
import { SEM_CONCLUSAO } from "@/lib/trabalhadores/metricas/definicoes";
import { ClipboardText } from "@/lib/ui/icons";

import { dataHora, periodo, valorDaMetrica } from "./formatos";
import { Aviso, CarregarMais, Casca, Consulta, Detalhes, Lista, Secao, useFormato, useTitulo } from "./pecas";
import { GRAU, METRICA, RECOMENDACAO, SITUACAO_DA_AVALIACAO, SITUACAO_DO_ENSAIO } from "./rotulos";

export function Resultados({ tarefaId }: { tarefaId?: string }) {
  const { t, tag, fuso } = useFormato();
  const avaliacoes = useAvaliacoes(tarefaId);
  const ensaios = useEnsaios();
  return (
    <Casca aba="/app/trabalhadores/resultados">
      {tarefaId ? (
        <Aviso
          titulo={t("Mostrando só os resultados de uma tarefa.")}
          acao={
            <Button asChild variant="outline">
              <Link href="/app/trabalhadores/resultados">{t("Ver todos")}</Link>
            </Button>
          }
        />
      ) : null}
      <Secao titulo={t("O que aconteceu depois das mudanças")}>
        <Consulta
          consulta={{ ...avaliacoes, data: avaliacoes.data?.pages.flatMap((p) => p.data) }}
          estaVazio={(l) => l.length === 0}
          vazio={
            <EmptyState
              icon={ClipboardText}
              headline="Nenhum resultado para mostrar ainda"
              subcopy="Depois que uma mudança é aplicada, a equipe marca uma data e mede se ela ajudou."
            />
          }
        >
          {(lista) => (
            <div className="space-y-4">
              {lista.map((a) => (
                <Avaliacao key={a.id} avaliacao={a} />
              ))}
            </div>
          )}
        </Consulta>
        <CarregarMais consulta={avaliacoes} />
      </Secao>
      {tarefaId ? null : (
        <Secao titulo={t("Testes de agentes")}>
          <Consulta
            consulta={{ ...ensaios, data: ensaios.data?.pages.flatMap((p) => p.data) }}
            estaVazio={(l) => l.length === 0}
            vazio={
              <p className="text-sm text-text-muted">
                {t("Nenhum teste ainda. Ele começa na proposta que muda um agente.")}
              </p>
            }
          >
            {(lista) => (
              <Lista>
                {lista.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                    <Link
                      href={`/app/trabalhadores/ensaios/${e.id}`}
                      className="min-w-0 flex-1 basis-60 font-medium hover:underline"
                    >
                      {e.agente.nome ?? t("agente removido")}
                    </Link>
                    <span className="text-text-muted">
                      {e.placar
                        ? t("melhor em {a} de {b}")
                            .replace("{a}", e.placar.melhor.toLocaleString(tag))
                            .replace("{b}", e.placar.casos.toLocaleString(tag))
                        : t(SITUACAO_DO_ENSAIO[e.situacao])}
                    </span>
                    <span className="text-xs text-text-muted">{dataHora(e.criado_em, tag, fuso)}</span>
                  </li>
                ))}
              </Lista>
            )}
          </Consulta>
          <CarregarMais consulta={ensaios} />
        </Secao>
      )}
    </Casca>
  );
}

function Avaliacao({ avaliacao: a }: { avaliacao: AvaliacaoDoResultado }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const retratos = [
    { rotulo: t("Antes"), m: a.referencia },
    { rotulo: t("Depois"), m: a.resultado },
  ];
  return (
    <Card className="space-y-4 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-60 space-y-1">
          <h3 className="font-semibold [overflow-wrap:anywhere]">
            <Link href={`/app/trabalhadores/tarefas/${a.tarefa_id}`} className="hover:underline">
              {titulo(a.tarefa_titulo)}
            </Link>
          </h3>
          <p className="text-xs text-text-muted">
            {t(METRICA[a.indicador])}
            {` · ${t("{n} no grupo acompanhado").replace("{n}", a.grupo_total.toLocaleString(tag))}`}
          </p>
        </div>
        <Badge variant={a.situacao === "medida" ? "success" : "neutral"}>{t(SITUACAO_DA_AVALIACAO[a.situacao])}</Badge>
      </div>
      {a.situacao === "agendada" ? (
        <p>{t("Será medido em {data}.").replace("{data}", dataHora(a.medir_em, tag, fuso))}</p>
      ) : null}
      {a.situacao === "sem_dado" ? <p>{t("Não houve dados suficientes para medir. Isso não quer dizer zero.")}</p> : null}
      {a.situacao === "medida" ? (
        <dl className="grid gap-3 sm:grid-cols-2">
          {retratos.map(({ rotulo, m }) => (
            <div key={rotulo} className="rounded-md border border-border p-3">
              <dt className="text-xs text-text-muted">
                {rotulo}
                {m ? ` · ${periodo(m.de, m.ate, tag, fuso)}` : null}
              </dt>
              <dd className="text-lg font-semibold tabular-nums">{m ? valorDaMetrica(m, t, tag) : t("não medido")}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {a.grau && a.proposta_id ? <p>{t(GRAU[a.grau])}</p> : null}
      {a.situacao === "medida" && !a.proposta_id ? (
        <p>{t("Esta medição não é de uma mudança. Ela só mostra o antes e o depois.")}</p>
      ) : null}
      {a.ressalvas.filter((r) => SEM_CONCLUSAO.has(r)).map(t).map((r) => (
        <p key={r}>{r}</p>
      ))}
      {!a.proposta_id ? null : a.recomendacao ? (
        <p>
          <span className="text-text-muted">{t("Recomendação")}: </span>
          <span className="font-medium">{t(RECOMENDACAO[a.recomendacao])}</span>
        </p>
      ) : a.situacao === "medida" ? (
        <p>{t("Só com este número, o sistema não recomenda. A decisão é sua.")}</p>
      ) : null}
      {a.ressalvas.length > 0 || a.resultado ? (
        <Detalhes titulo={t("Como foi medido")}>
          <ul className="space-y-1 text-text-muted">
            {a.resultado ? <li>{t(a.resultado.definicao)}</li> : null}
            {a.ressalvas.filter((r) => !SEM_CONCLUSAO.has(r)).map(t).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Detalhes>
      ) : null}
      {a.proposta_id ? (
        <Button asChild variant="outline" size="sm">
          <Link href={`/app/trabalhadores/propostas/${a.proposta_id}`}>
            {a.recomendacao === "reverter" ? t("Abrir para desfazer") : t("Ver a mudança")}
          </Link>
        </Button>
      ) : null}
    </Card>
  );
}
