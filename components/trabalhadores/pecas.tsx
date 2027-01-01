"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { copyToClipboard } from "@/lib/clipboard";
import { FUSO_PADRAO, fusoValido } from "@/lib/tempo/fusos";
import type { SituacaoDaTarefa, TipoDeTarefa } from "@/lib/trabalhadores/contratos";
import { comOSistema, type PendenciasDaTarefa } from "@/lib/trabalhadores/respostas";
import { Info, Plus, Warning } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { SITUACAO_DA_TAREFA, TOM_DA_TAREFA, motivoConhecido } from "./rotulos";

/** O que o banco grava no lugar de um texto apagado. */
const REDIGIDO = "[redigido]";
export const apagado = (texto: string | null): boolean => texto === null || texto.trim() === REDIGIDO;

/** Fuso da empresa: períodos, rotinas e datas do módulo são contados nele. */
export function useFusoDaEmpresa(): string {
  const { activeOrg } = useAuth();
  return activeOrg?.timezone && fusoValido(activeOrg.timezone) ? activeOrg.timezone : FUSO_PADRAO;
}

const ABAS = [
  { href: "/app/trabalhadores", rotulo: "Início" },
  { href: "/app/trabalhadores/tarefas", rotulo: "Tarefas" },
  { href: "/app/trabalhadores/aprovacoes", rotulo: "Aprovações" },
  { href: "/app/trabalhadores/rotinas", rotulo: "Rotinas" },
  { href: "/app/trabalhadores/equipe", rotulo: "Equipe" },
  { href: "/app/trabalhadores/resultados", rotulo: "Resultados" },
] as const;

/** Moldura das telas de uso: título, uma ação principal e as abas. */
export function Casca({ aba, children }: { aba: (typeof ABAS)[number]["href"]; children: ReactNode }) {
  const t = useT();
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("Trabalhadores")}</h1>
        <Button asChild>
          <Link href="/app/trabalhadores/nova">
            <Plus aria-hidden />
            {t("Nova tarefa")}
          </Link>
        </Button>
      </header>
      <nav aria-label={t("Partes de Trabalhadores")} className="flex gap-6 overflow-x-auto border-b border-border">
        {ABAS.map((a) => (
          <Link
            key={a.href}
            href={a.href}
            aria-current={a.href === aba ? "page" : undefined}
            className={cn(
              "-mb-px flex min-h-11 items-center border-b-2 text-sm whitespace-nowrap lg:min-h-9",
              "focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden focus-visible:ring-inset",
              a.href === aba
                ? "border-accent font-semibold text-text"
                : "border-transparent text-text-muted hover:text-text",
            )}
          >
            {t(a.rotulo)}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** Moldura das telas com endereço próprio (uma tarefa, uma análise...): volta e título. */
export function CascaDeDetalhe({
  voltar,
  rotuloDeVoltar,
  children,
}: {
  voltar: string;
  rotuloDeVoltar: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
      <Link
        href={voltar}
        className="flex min-h-11 w-fit items-center gap-1 text-sm text-text-muted underline underline-offset-4 hover:text-text lg:min-h-0"
      >
        <span aria-hidden="true">←</span>
        {rotuloDeVoltar}
      </Link>
      {children}
    </div>
  );
}

export function Secao({ titulo, acao, children }: { titulo: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3" aria-label={titulo}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{titulo}</h2>
        {acao}
      </div>
      {children}
    </section>
  );
}

interface ConsultaNaTela<D> {
  data: D | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** Os quatro estados de uma consulta. Falha com dado antigo na mão mantém o dado e avisa. */
export function Consulta<D>({
  consulta,
  vazio,
  estaVazio,
  children,
}: {
  consulta: ConsultaNaTela<D>;
  vazio?: ReactNode;
  estaVazio?: (dado: D) => boolean;
  children: (dado: D) => ReactNode;
}) {
  const t = useT();
  if (consulta.data === undefined && consulta.isPending) {
    return (
      <div role="status" aria-label={t("Carregando.")} className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-2/3" />
      </div>
    );
  }
  const falha = consulta.isError ? (
    <Aviso
      tom="erro"
      titulo={
        consulta.error instanceof ApiError && consulta.error.status === 404
          ? t("Não encontramos o que você abriu. Pode ter sido apagado ou os trabalhadores foram desligados.")
          : consulta.data === undefined
            ? t("Não foi possível carregar.")
            : t("Não foi possível atualizar. Você está vendo a última versão carregada.")
      }
      acao={
        <Button variant="outline" onClick={() => void consulta.refetch()}>
          {t("Tentar novamente")}
        </Button>
      }
    />
  ) : null;
  if (consulta.data === undefined) return falha;
  return (
    <>
      {falha}
      {vazio !== undefined && estaVazio?.(consulta.data) ? vazio : children(consulta.data)}
    </>
  );
}

const TOM_DO_AVISO = {
  info: "border-border bg-surface",
  atencao: "border-warning/35 bg-warning-bg",
  erro: "border-error/35 bg-error-bg",
} as const;

export function Aviso({
  tom = "info",
  titulo,
  children,
  acao,
}: {
  tom?: keyof typeof TOM_DO_AVISO;
  titulo: ReactNode;
  children?: ReactNode;
  acao?: ReactNode;
}) {
  const Icone = tom === "info" ? Info : Warning;
  return (
    <div
      role={tom === "erro" ? "alert" : undefined}
      className={cn("flex flex-wrap items-start gap-3 rounded-lg border p-4", TOM_DO_AVISO[tom])}
    >
      <Icone size={20} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 basis-60 space-y-1 text-sm">
        <p className="font-medium [overflow-wrap:anywhere]">{titulo}</p>
        {children ? <div className="text-text-muted">{children}</div> : null}
      </div>
      {acao ? <div className="flex flex-wrap gap-2">{acao}</div> : null}
    </div>
  );
}

export function SeloDaTarefa({ tarefa: x }: { tarefa: PendenciasDaTarefa & { situacao: SituacaoDaTarefa; tipo?: TipoDeTarefa } }) {
  const t = useT();
  const { situacao, tipo } = x;
  // Em revisão, quem age pode ser o sistema, e nem tudo o que espera a pessoa é decisão.
  if (situacao === "em_revisao" && x.decisoes_pendentes === 0) {
    return (
      <Badge variant={comOSistema(x) ? "info" : "warning"} className="shrink-0 whitespace-nowrap">
        {!comOSistema(x) ? t("Mudança sem confirmação") : x.aplicando ? t("Aplicando a mudança") : t("Terminando a etapa")}
      </Badge>
    );
  }
  // Contribuir não entra na fila de ninguém: quem faz o próximo passo é a pessoa.
  if (tipo === "contribuir" && situacao === "na_fila") {
    return (
      <Badge variant={TOM_DA_TAREFA.aguardando_resposta} className="shrink-0 whitespace-nowrap">
        {t("Com você")}
      </Badge>
    );
  }
  return (
    <Badge variant={TOM_DA_TAREFA[situacao]} className="shrink-0 whitespace-nowrap">
      {t(SITUACAO_DA_TAREFA[situacao])}
    </Badge>
  );
}

export function useMotivo(): (codigo: string | null) => string {
  const t = useT();
  return (codigo) => t(motivoConhecido(codigo));
}

export function useTitulo(): (titulo: string | null) => string {
  const t = useT();
  return (titulo) => {
    if (titulo === null || apagado(titulo)) return t("Texto apagado por privacidade");
    // Os dois que o próprio sistema grava (`avaliacao/medir.ts`). Os demais são de quem escreveu.
    if (titulo === "Resultado depois da mudança") return t("Resultado depois da mudança");
    if (titulo === "Resultado da medição") return t("Resultado da medição");
    return titulo;
  };
}

/** Diz por que o texto sumiu: sem isto, quem abre acha que o sistema perdeu o trabalho dele. */
export function AvisoDeTextoApagado() {
  const t = useT();
  return (
    <Aviso titulo={t("O texto desta tarefa foi apagado por privacidade.")}>
      {t(
        "Os dados de um cliente ligado a ela foram apagados a pedido, e o texto que podia falar dele foi junto. Não dá para recuperar nem continuar esta tarefa. Se ainda precisar, crie outra sem dados de clientes.",
      )}
    </Aviso>
  );
}

/** Quadro de linhas separadas por divisória. */
export function Lista({ children, rotulo }: { children: ReactNode; rotulo?: string }) {
  return (
    <Card>
      <ul className="divide-y divide-border" aria-label={rotulo}>
        {children}
      </ul>
    </Card>
  );
}

export function CarregarMais({
  consulta,
}: {
  consulta: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
}) {
  const t = useT();
  if (!consulta.hasNextPage) return null;
  return (
    <div className="flex justify-center">
      <Button variant="outline" disabled={consulta.isFetchingNextPage} onClick={() => void consulta.fetchNextPage()}>
        {consulta.isFetchingNextPage ? t("Carregando.") : t("Carregar mais")}
      </Button>
    </div>
  );
}

export function Progresso({ feito, total, rotulo }: { feito: number; total: number; rotulo: string }) {
  const parte = total > 0 ? Math.min(100, Math.round((feito / total) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={rotulo}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={parte}
      className="h-1.5 overflow-hidden rounded-full bg-border"
    >
      <div className="h-full bg-accent transition-[width] duration-fast" style={{ width: `${parte}%` }} />
    </div>
  );
}

/** Texto que abre no lugar, pelo elemento nativo: teclado e leitor de tela já funcionam. */
export function Detalhes({
  titulo,
  children,
  aoAbrir,
  className,
}: {
  titulo: ReactNode;
  children: ReactNode;
  aoAbrir?: (aberto: boolean) => void;
  className?: string;
}) {
  return (
    <details className={className} onToggle={(e) => aoAbrir?.(e.currentTarget.open)}>
      <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm text-accent underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden lg:min-h-8">
        {titulo}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

/** Pares rótulo e valor. */
export function Dados({ itens }: { itens: [rotulo: string, valor: ReactNode][] }) {
  return (
    <dl className="space-y-2 text-sm">
      {itens.map(([rotulo, valor]) => (
        <div key={rotulo} className="flex flex-wrap justify-between gap-x-4">
          <dt className="text-text-muted">{rotulo}</dt>
          <dd className="text-right font-medium">{valor}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Comando para o servidor, com o botão de copiar. */
export function Comando({ texto }: { texto: string }) {
  const { t } = useFormato();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 basis-60 overflow-x-auto rounded-md border border-border bg-surface p-2 text-xs text-text">
        {texto}
      </code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() =>
          void copyToClipboard(texto).then((ok) =>
            ok ? toast.success(t("Copiado.")) : toast.error(t("Não foi possível copiar. Selecione o texto e copie.")),
          )
        }
      >
        {t("Copiar")}
      </Button>
    </div>
  );
}

export function useFormato() {
  return { t: useT(), tag: useTagDeIdioma(), fuso: useFusoDaEmpresa() };
}
