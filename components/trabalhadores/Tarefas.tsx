"use client";

import Link from "next/link";
import { useState } from "react";

import { EmptyState } from "@/components/empty/EmptyState";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useMudarTarefa } from "@/hooks/trabalhadores/acoes";
import { useTarefas } from "@/hooks/trabalhadores/consultas";
import type { SituacaoDaTarefa } from "@/lib/trabalhadores/contratos";
import type { FiltroDeTarefa, TarefaResumo } from "@/lib/trabalhadores/respostas";
import { ClipboardText, DotsThree } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { acoesDaSituacao, colunaDe, dataHora, proximoPasso, semNovidade } from "./formatos";
import { CarregarMais, Casca, Consulta, Lista, SeloDaTarefa, apagado, useFormato, useMotivo, useTitulo } from "./pecas";
import { ORIGEM, PRIORIDADE } from "./rotulos";

const FILTROS: { valor: FiltroDeTarefa; rotulo: string }[] = [
  { valor: "todas", rotulo: "Todas" },
  { valor: "minhas_decisoes", rotulo: "Minhas decisões" },
  { valor: "bloqueadas", rotulo: "Bloqueadas" },
  { valor: "em_execucao", rotulo: "Em execução" },
  { valor: "acompanhando", rotulo: "Acompanhando resultado" },
];

/** O servidor muda a situação; o quadro só mostra. Por isso não se arrasta. */
const COLUNAS: { rotulo: string; situacoes: SituacaoDaTarefa[] }[] = [
  { rotulo: "Precisa de você", situacoes: ["aguardando_resposta", "em_revisao"] },
  { rotulo: "Em execução", situacoes: ["em_execucao"] },
  { rotulo: "Na fila", situacoes: ["na_fila"] },
  { rotulo: "Paradas", situacoes: ["bloqueada", "pausada"] },
  { rotulo: "Acompanhando resultado", situacoes: ["acompanhando"] },
  { rotulo: "Encerradas", situacoes: ["concluida", "falhou", "cancelada"] },
];

export type VisaoDasTarefas = "lista" | "quadro";

function endereco(filtro: FiltroDeTarefa, ver: VisaoDasTarefas): string {
  const q = new URLSearchParams();
  if (filtro !== "todas") q.set("filtro", filtro);
  if (ver !== "lista") q.set("ver", ver);
  const texto = q.toString();
  return `/app/trabalhadores/tarefas${texto ? `?${texto}` : ""}`;
}

export function Tarefas({ filtro, ver }: { filtro: FiltroDeTarefa; ver: VisaoDasTarefas }) {
  const { t } = useFormato();
  const [digitado, setDigitado] = useState("");
  const [busca, setBusca] = useState("");
  const consulta = useTarefas({ filtro, busca: busca || undefined });
  const tarefas = consulta.data?.pages.flatMap((p) => p.data);

  const opcao = (href: string, rotulo: string, ligada: boolean) => (
    <Button key={href} asChild variant="outline" size="sm" ativo={ligada}>
      <Link href={href} aria-current={ligada ? "true" : undefined}>
        {rotulo}
      </Link>
    </Button>
  );

  return (
    <Casca aba="/app/trabalhadores/tarefas">
      <div className="flex flex-wrap items-center gap-3">
        <nav aria-label={t("Filtrar tarefas")} className="flex flex-wrap gap-2">
          {FILTROS.map((f) => opcao(endereco(f.valor, ver), t(f.rotulo), f.valor === filtro))}
        </nav>
        <nav aria-label={t("Forma de ver")} className="flex gap-2 sm:ml-auto">
          {opcao(endereco(filtro, "lista"), t("Lista"), ver === "lista")}
          {opcao(endereco(filtro, "quadro"), t("Quadro"), ver === "quadro")}
        </nav>
      </div>
      <form
        role="search"
        className="flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setBusca(digitado.trim());
        }}
      >
        <Input
          type="search"
          value={digitado}
          onChange={(e) => {
            setDigitado(e.target.value);
            if (e.target.value === "") setBusca("");
          }}
          aria-label={t("Buscar tarefa pelo título")}
          placeholder={t("Buscar tarefa pelo título")}
        />
        <Button type="submit" variant="outline">
          {t("Buscar")}
        </Button>
      </form>
      <Consulta
        consulta={{ ...consulta, data: tarefas }}
        estaVazio={(l) => l.length === 0}
        vazio={
          filtro === "todas" && !busca ? (
            <EmptyState
              icon={ClipboardText}
              headline="Nenhuma tarefa ainda"
              subcopy="Peça a primeira análise. A equipe lê as conversas e mostra o que encontrou, com provas."
              primary={{ label: t("Nova tarefa"), href: "/app/trabalhadores/nova" }}
            />
          ) : (
            <EmptyState
              icon={ClipboardText}
              headline="Nenhuma tarefa aqui"
              subcopy="Mude o filtro ou a busca para ver as outras."
              primary={
                // A busca não está no endereço: o link sozinho deixaria a tela vazia.
                busca
                  ? { label: t("Limpar busca"), onClick: () => (setDigitado(""), setBusca("")) }
                  : { label: t("Ver todas as tarefas"), href: "/app/trabalhadores/tarefas" }
              }
            />
          )
        }
      >
        {(lista) => (ver === "quadro" ? <Quadro tarefas={lista} faltam={consulta.hasNextPage} /> : <LinhasDeTarefa tarefas={lista} />)}
      </Consulta>
      <CarregarMais consulta={consulta} />
    </Casca>
  );
}

export function LinhasDeTarefa({ tarefas, rotulo }: { tarefas: TarefaResumo[]; rotulo?: string }) {
  return (
    <Lista rotulo={rotulo}>
      {tarefas.map((x) => (
        <li key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap sm:px-5">
          <ResumoDaTarefa tarefa={x} className="min-w-0 flex-1 basis-60" />
          <SeloDaTarefa tarefa={x} />
          <Comandos tarefa={x} />
        </li>
      ))}
    </Lista>
  );
}

function ResumoDaTarefa({ tarefa: x, className }: { tarefa: TarefaResumo; className?: string }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const motivo = useMotivo();
  const passo = apagado(x.titulo) ? null : proximoPasso(x, t);
  const parada = semNovidade(x, t, tag);
  return (
    <div className={cn("space-y-1", className)}>
      <Link
        href={`/app/trabalhadores/tarefas/${x.id}`}
        className="font-medium [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden"
      >
        {titulo(x.titulo)}
      </Link>
      <p className="text-xs text-text-muted">
        {[
          x.trabalhador?.nome ?? (x.tipo === "contribuir" ? null : t("A equipe decide quem faz")),
          t(ORIGEM[x.origem]),
          dataHora(x.criada_em, tag, fuso),
          x.prioridade === "normal" ? null : `${t("Prioridade")}: ${t(PRIORIDADE[x.prioridade])}`,
          x.prazo_em ? `${t("Prazo")}: ${dataHora(x.prazo_em, tag, fuso)}` : null,
          x.filhas_total > 0
            ? t("{a} de {b} partes encerradas")
                .replace("{a}", String(x.filhas_encerradas))
                .replace("{b}", String(x.filhas_total))
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {x.sobre ? (
        <p className="text-xs text-text-muted [overflow-wrap:anywhere]">
          {t("Sobre")}: {x.sobre.nome}
          {x.sobre.mais > 0 ? ` ${t("e mais {n}").replace("{n}", x.sobre.mais.toLocaleString(tag))}` : null}
        </p>
      ) : null}
      {x.motivo ? <p className="text-xs text-text-muted">{motivo(x.motivo)}</p> : null}
      {passo ? (
        <p className="text-xs">
          <span className="text-text-muted">{t("Próximo passo")}: </span>
          {passo}
        </p>
      ) : null}
      {parada ? <p className="text-xs text-text-muted">{parada}</p> : null}
    </div>
  );
}

/** `faltam`: há tarefas que o servidor ainda não mandou, e a contagem da coluna não é o total. */
function Quadro({ tarefas, faltam }: { tarefas: TarefaResumo[]; faltam: boolean }) {
  const { t, tag } = useFormato();
  return (
    <>
      {faltam ? (
        <p className="text-sm text-text-muted">
          {t("O quadro mostra só as tarefas já carregadas. Toque em “Carregar mais” para ver as outras.")}
        </p>
      ) : null}
      <div className="flex gap-4 overflow-x-auto pb-2" tabIndex={0} role="group" aria-label={t("Quadro de tarefas")}>
        {COLUNAS.map((c) => {
          const daColuna = tarefas.filter((x) => c.situacoes.includes(colunaDe(x)));
          return (
            // No celular só cabe uma coluna: as vazias vão para o fim, e o quadro abre onde há tarefa.
            <section
              key={c.rotulo}
              aria-label={t(c.rotulo)}
              className={cn("w-72 shrink-0 space-y-3", daColuna.length === 0 && "max-sm:order-last")}
            >
              <h2 className="flex justify-between text-sm font-semibold">
                {t(c.rotulo)}
                <span className="font-normal text-text-muted tabular-nums">
                  {faltam ? t("{n} até aqui").replace("{n}", daColuna.length.toLocaleString(tag)) : daColuna.length.toLocaleString(tag)}
                </span>
              </h2>
              <ul className="space-y-3">
                {daColuna.map((x) => (
                  <li key={x.id} className="space-y-3 rounded-lg border border-border bg-surface p-3">
                    <ResumoDaTarefa tarefa={x} />
                    <div className="flex items-center justify-between gap-2">
                      <SeloDaTarefa tarefa={x} />
                      <Comandos tarefa={x} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

function Comandos({ tarefa }: { tarefa: TarefaResumo }) {
  const { t } = useFormato();
  const titulo = useTitulo();
  const mudar = useMudarTarefa();
  const [cancelando, setCancelando] = useState(false);
  const acoes = acoesDaSituacao(tarefa.situacao);
  if (acoes.length === 0) return <span className="w-9 shrink-0 max-sm:hidden" aria-hidden />;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={mudar.isPending}
            aria-label={t("Comandos de {tarefa}").replace("{tarefa}", titulo(tarefa.titulo))}
          >
            <DotsThree aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {acoes.includes("pausar") && tarefa.tipo !== "contribuir" && (
            <DropdownMenuItem onSelect={() => mudar.mutate({ id: tarefa.id, acao: "pausar" })}>
              {t("Pausar")}
            </DropdownMenuItem>
          )}
          {acoes.includes("retomar") && (
            <DropdownMenuItem onSelect={() => mudar.mutate({ id: tarefa.id, acao: "retomar" })}>
              {tarefa.situacao === "falhou" ? t("Tentar de novo") : t("Retomar")}
            </DropdownMenuItem>
          )}
          {acoes.includes("cancelar") && (
            <DropdownMenuItem onSelect={() => setCancelando(true)}>{t("Cancelar tarefa")}</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmarCancelamento
        aberto={cancelando}
        aoMudar={setCancelando}
        titulo={titulo(tarefa.titulo)}
        aoConfirmar={() => mudar.mutate({ id: tarefa.id, acao: "cancelar" })}
      />
    </>
  );
}

export function ConfirmarCancelamento({
  aberto,
  aoMudar,
  titulo,
  aoConfirmar,
}: {
  aberto: boolean;
  aoMudar: (aberto: boolean) => void;
  titulo: string;
  aoConfirmar: () => void;
}) {
  const { t } = useFormato();
  return (
    <AlertDialog open={aberto} onOpenChange={aoMudar}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Cancelar “{tarefa}”?").replace("{tarefa}", titulo)}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "O trabalho para e as partes passadas a outros trabalhadores também. O que já foi aplicado continua valendo; o que não foi aplicado é descartado.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
          <AlertDialogAction onClick={aoConfirmar}>{t("Cancelar tarefa")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
