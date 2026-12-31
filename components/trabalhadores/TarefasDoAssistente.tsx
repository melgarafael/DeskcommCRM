"use client";

import Link from "next/link";

import { useTarefasDoAssistente } from "@/hooks/trabalhadores/useTarefasDoAssistente";

import { SeloDaTarefa, useFormato, useTitulo } from "./pecas";

/** Na janela do Assistente: o que a pessoa passou para a equipe nesta conversa, e o que voltou. */
export function TarefasDoAssistente({ conversa, aoAbrir }: { conversa: string; aoAbrir: () => void }) {
  const { t } = useFormato();
  const titulo = useTitulo();
  const consulta = useTarefasDoAssistente(conversa);
  if (consulta.isError) {
    return <p className="text-sm text-text-muted">{t("Não foi possível carregar o que você passou para a equipe.")}</p>;
  }
  if (!consulta.data?.length) return null;
  return (
    <section aria-label={t("Passado para a equipe de IA")} className="space-y-2 rounded-md border border-border p-3 text-sm">
      <h3 className="font-medium">{t("Passado para a equipe de IA")}</h3>
      <ul className="space-y-3">
        {consulta.data.map((x) => (
          <li key={x.id} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link
                href={`/app/trabalhadores/tarefas/${x.id}`}
                onClick={aoAbrir}
                className="min-w-0 underline underline-offset-4 [overflow-wrap:anywhere]"
              >
                {titulo(x.titulo)}
              </Link>
              <SeloDaTarefa tarefa={x} />
            </div>
            {x.resultado ? <p className="line-clamp-4 whitespace-pre-wrap text-text-muted [overflow-wrap:anywhere]">{x.resultado}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
