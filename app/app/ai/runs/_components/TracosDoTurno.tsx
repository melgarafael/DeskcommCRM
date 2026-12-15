"use client";

/**
 * A TELA DO TRAÇO DO TURNO (#3201, fatia que faltava).
 *
 * O expurgo (`fn_expurgar_traco_do_turno_vencido`, pelo cron de retenção) e o
 * leitor (`GET /api/v1/ai/turn-traces`) entraram nos PRs #3516/#3540. Faltava
 * quem LÊ: até aqui o traço era escrito, podado e servido por uma rota que
 * nenhuma tela chamava.
 *
 * ─── Por que é uma aba de "Execuções de IA", e não uma página nova ─────────
 *
 * É a mesma pergunta que traz alguém àquela tela — "o agente parou de
 * responder, o que aconteceu?" —, um nível abaixo: lá se vê a chamada de
 * modelo, aqui o TURNO inteiro (quais ferramentas entraram, quais falharam,
 * que fontes de conhecimento estavam ligadas e como terminou). A rota já exige
 * `manager` e resolve a organização pela sessão; a aba herda as duas portas
 * porque vive debaixo do mesmo `page.tsx`. Se a decisão de produto for um item
 * próprio no menu, o componente não muda: só o link.
 *
 * ─── O que esta tela NÃO mostra, de propósito ──────────────────────────────
 *
 * Telefone, e-mail, nome de contato e texto de mensagem. A identificação do
 * turno é o `job_id` (o mesmo id que aparece na fila e em `llm_calls`), e cada
 * campo é lido UM A UM do recibo. Não se espalha o objeto da linha em lugar
 * nenhum: é essa disciplina que impede um telefone de entrar na tela no dia em
 * que o recibo ganhar um campo novo.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import {
  codigoCurto,
  houveCorte,
  passosDoRastro,
  resumoDasFerramentas,
  type ReciboDoTraco,
} from "@/lib/traco-do-turno/leitura-do-traco";

import { AbasDasExecucoes } from "./AbasDasExecucoes";

/** Motivo que a rota dá quando a lista vem vazia — `null` quando há traço. */
type MotivoDoVazio = "nenhum_turno_na_janela" | "fora_da_retencao" | null;

interface Resposta {
  tracos: ReciboDoTraco[];
  total: number;
  motivo_do_vazio: MotivoDoVazio;
  janela: { de: string; ate: string; dias: number };
  retencao_dias: number;
  truncado_pela_retencao: boolean;
}

const ROTULO_DO_STATUS: Record<string, string> = {
  completed: "completo",
  failed: "falhou",
  aborted: "adiado",
};

/** O estado da ferramenta, do ponto de vista de quem lê o rastro. */
const ROTULO_DO_ESTADO: Record<string, string> = {
  ok: "deu certo",
  falhou: "falhou",
  bloqueada: "bloqueada",
};

const LIMITE = 50;

export function TracosDoTurno() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [dados, setDados] = useState<Resposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    // Mesmo tratamento das telas irmãs: resposta não-JSON vira frase, não um
    // "Carregando…" eterno.
    try {
      const resposta = await fetch(`/api/v1/ai/turn-traces?limite=${LIMITE}`);
      const texto = await resposta.text();
      let json: { data?: Resposta; error?: { message?: string } };
      try {
        json = JSON.parse(texto);
      } catch {
        setErro(`${t("resposta inesperada do servidor")} (${resposta.status})`);
        return;
      }
      if (!resposta.ok || !json.data) {
        setErro(json.error?.message ? t(json.error.message) : t("não consegui carregar"));
        return;
      }
      setErro(null);
      setDados(json.data);
    } catch {
      setErro(t("não consegui falar com o servidor"));
    }
  }, [t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const dinheiro = useMemo(
    () =>
      new Intl.NumberFormat(tagDoIdioma, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      }),
    [tagDoIdioma],
  );

  if (erro) {
    return (
      <div className="mx-auto w-full max-w-5xl p-6">
        <Cabecalho />
        <Card className="border-destructive/40 p-6">
          <h2 className="font-medium">{t("Não consegui carregar o traço do turno")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{erro}</p>
          <Button className="mt-4" variant="outline" onClick={() => void carregar()}>
            {t("Tentar de novo")}
          </Button>
        </Card>
      </div>
    );
  }

  if (!dados) {
    return (
      <div className="mx-auto w-full max-w-5xl p-6 text-sm text-muted-foreground">
        {t("Carregando…")}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl p-6" data-testid="tracos-do-turno">
      <Cabecalho />

      {dados.tracos.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground" data-testid="tracos-vazios">
          {dados.motivo_do_vazio === "fora_da_retencao"
            ? t("O período pedido está fora do prazo de retenção: o traço já foi apagado.")
            : t(
                "Nenhum turno nesta janela. Assim que o agente atender alguém, o traço aparece aqui.",
              )}
        </Card>
      ) : (
        <div className="space-y-2">
          {/* A rota ainda não tem cursor: no teto, a tela avisa em vez de cortar calada. */}
          {dados.tracos.length >= LIMITE && (
            <p className="text-xs text-muted-foreground" data-testid="tracos-cortados">
              {t("Mostrando os 50 turnos mais recentes desta janela.")}
            </p>
          )}
          {dados.tracos.map((traco) => {
            const resumo = resumoDasFerramentas(traco.ferramentas);
            const codigo = codigoCurto(traco.job_id) ?? codigoCurto(traco.preview_run_id);
            const expandido = aberto === traco.id;
            return (
              <Card key={traco.id} className="p-4" data-testid={`traco-${traco.id}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm" data-testid="codigo-do-turno">
                      {codigo === null ? t("sem identificador") : `#${codigo}`}
                    </span>
                    <Badge
                      variant={traco.status === "completed" ? "default" : "destructive"}
                      className="text-xs"
                    >
                      {t(ROTULO_DO_STATUS[traco.status] ?? "desconhecido")}
                    </Badge>
                    {traco.is_dry_run && (
                      <Badge variant="outline" className="text-xs">
                        {t("prévia")}
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-xs text-muted-foreground">
                    {traco.provider ?? "—"} · {traco.model ?? "—"}
                  </span>
                </div>

                <p className="mt-2 text-xs text-muted-foreground">
                  {new Date(traco.created_at).toLocaleString(tagDoIdioma)}
                  {` · ${resumo.total} ${resumo.total === 1 ? t("ferramenta") : t("ferramentas")}`}
                  {resumo.falharam > 0
                    ? ` · ${resumo.falharam} ${resumo.falharam === 1 ? t("falhou") : t("falharam")}`
                    : ""}
                  {resumo.bloqueadas > 0
                    ? ` · ${resumo.bloqueadas} ${resumo.bloqueadas === 1 ? t("bloqueada") : t("bloqueadas")}`
                    : ""}
                  {traco.tokens_in !== null || traco.tokens_out !== null
                    ? ` · ${(traco.tokens_in ?? 0) + (traco.tokens_out ?? 0)} ${t("tokens")}`
                    : ""}
                  {traco.cost_cents !== null ? ` · ${dinheiro.format(traco.cost_cents / 100)}` : ""}
                  {traco.latency_ms !== null ? ` · ${traco.latency_ms} ms` : ""}
                </p>

                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  aria-expanded={expandido}
                  onClick={() => setAberto(expandido ? null : traco.id)}
                  data-testid={`abrir-rastro-${traco.id}`}
                >
                  {expandido ? t("Ocultar o rastro") : t("Ver o rastro")}
                </Button>

                {expandido && <Rastro traco={traco} />}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Cabecalho() {
  const t = useT();
  return (
    <header className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("Traço do turno")}</h1>
      <AbasDasExecucoes atual="Traço do turno" />
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        {t(
          "O que o agente fez em cada turno, passo a passo: as ferramentas que chamou, as habilidades que carregou, as fontes ligadas e como terminou. Só identificadores técnicos — nenhum telefone, e-mail ou texto de conversa.",
        )}
      </p>
    </header>
  );
}

/**
 * O rastro encadeado do turno. Só as ferramentas levam número: elas vêm na
 * sequência em que foram chamadas. As habilidades são gravadas por nome
 * (`order by skill_name` em `traco-do-turno.ts`) e as fontes são as LIGADAS ao
 * agente no turno — nenhuma das duas listas é ordem de tempo, e um número ali
 * prometeria uma sequência que o traço não guarda.
 */
function Rastro({ traco }: { traco: ReciboDoTraco }) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const passos = passosDoRastro(traco);
  const ferramentas = passos.filter((passo) => passo.tipo === "ferramenta");

  return (
    <div className="mt-4 border-t pt-3" data-testid={`detalhe-${traco.id}`}>
      {ferramentas.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="sem-ferramenta">
          {t("Este turno não chamou nenhuma ferramenta.")}
        </p>
      )}
      {passos.length > 0 && (
        <ol className="space-y-1 text-sm">
          {passos.map((passo, indice) => {
            if (passo.tipo === "ferramenta") {
              return (
                <li
                  key={`ferramenta-${passo.ordem}`}
                  className="flex flex-wrap items-baseline gap-2"
                  data-testid={`passo-ferramenta-${passo.ordem}`}
                >
                  <span className="font-mono text-xs text-muted-foreground">{passo.ordem}.</span>
                  <span className="font-medium">
                    {passo.nome ?? t("ferramenta não reconhecida")}
                  </span>
                  <Badge
                    variant={passo.estado === "ok" ? "secondary" : "destructive"}
                    className="text-xs"
                  >
                    {t(ROTULO_DO_ESTADO[passo.estado ?? ""] ?? "desconhecido")}
                  </Badge>
                  {passo.erro !== null && (
                    <span className="font-mono text-xs text-destructive">{passo.erro}</span>
                  )}
                  {passo.duracao_ms !== null && (
                    <span className="text-xs text-muted-foreground">{passo.duracao_ms} ms</span>
                  )}
                </li>
              );
            }
            if (passo.tipo === "skill") {
              return (
                <li key={`skill-${indice}`} className="flex flex-wrap items-baseline gap-2">
                  <span>{t("habilidade carregada")}</span>
                  <span className="font-mono text-xs">
                    {codigoCurto(passo.versao_id) ?? t("sem identificador")}
                  </span>
                </li>
              );
            }
            return (
              <li key={`fonte-${indice}`} className="flex flex-wrap items-baseline gap-2">
                <span>{t("fonte de conhecimento ligada ao agente")}</span>
                <span className="font-mono text-xs">
                  {codigoCurto(passo.id) ?? t("sem identificador")}
                </span>
                {passo.hashCurto !== null && (
                  <span className="font-mono text-xs text-muted-foreground">
                    #{passo.hashCurto}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {passo.ligada === false ? t("desligada") : t("ativa")}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {houveCorte(traco) && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("A lista de ferramentas foi cortada no limite do traço.")}
        </p>
      )}

      <p className="mt-2 text-xs text-muted-foreground">
        {`${t("Desfecho")}: ${t(ROTULO_DO_STATUS[traco.status] ?? "desconhecido")}`}
        {traco.abort_reason !== null ? ` · ${t("motivo")}: ${traco.abort_reason}` : ""}
        {traco.error_code !== null ? ` · ${t("código")}: ${traco.error_code}` : ""}
        {traco.messages_sent !== null ? ` · ${traco.messages_sent} ${t("mensagens enviadas")}` : ""}
        {` · ${new Date(traco.created_at).toLocaleString(tagDoIdioma)}`}
      </p>
    </div>
  );
}
