"use client";

import { useRef, useState } from "react";
import { FormularioDeTarefa } from "@/app/app/tasks/_components/FormularioDeTarefa";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { RascunhoDeTarefa } from "@/lib/assistente-gerencial/rascunho-de-tarefa";
import type { NovaTarefa, Tarefa } from "@/lib/tarefas/tipos";

export function RevisaoDaTarefa({
  proposta,
  chave,
  organizacao,
  usuario,
  concluir,
}: {
  proposta: RascunhoDeTarefa;
  chave: string;
  organizacao: string;
  usuario: string;
  concluir: (texto: string, gravada: boolean) => void;
}) {
  const t = useT();
  const cache = useQueryClient();
  const gravada = useRef(false);
  const [aberto, abrir] = useState(false);
  const emCurso = useRef(false);
  async function salvar(entrada: NovaTarefa) {
    if (emCurso.current) return;
    emCurso.current = true;
    try {
      const criada = await apiClient.post<{ data: { task: Tarefa } }>(
        "/api/v1/assistente-gerencial/tarefa",
        entrada,
        {
          idempotencyKey: chave,
          headers: { "x-assistente-empresa": organizacao, "x-assistente-usuario": usuario },
        },
      );
      gravada.current = true;
      void cache.invalidateQueries({ queryKey: ["crm_tasks"] });
      const id = criada.data.task.id;
      let recibo = t("Tarefa gravada. Confira os dados na lista de tarefas.");
      try {
        const { data } = await apiClient.get<{ data: { tasks: Tarefa[] } }>(
          "/api/v1/tasks?id=" + encodeURIComponent(id),
        );
        const salva = data.tasks.find(
          (item) => item.id === id && item.organization_id === organizacao,
        );
        if (salva) {
          recibo = [
            t("Tarefa conferida após salvar."),
            salva.title,
            salva.description,
            salva.due_date && new Date(salva.due_date).toLocaleString(),
            salva.assigned_to === usuario && t("Atribuída a mim"),
          ]
            .filter(Boolean)
            .join(" · ");
        }
      } catch {
        // A criação já foi confirmada. Uma falha na leitura não deve oferecer novo envio.
      }
      concluir(recibo, true);
    } finally {
      emCurso.current = false;
    }
  }
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => abrir(true)}>
        {t("Revisar tarefa")}
      </Button>
      {aberto && (
        <FormularioDeTarefa
          aberto
          sugestao={proposta}
          prazoSugerido={proposta.prazo ?? undefined}
          responsavelPadrao={proposta.para_mim ? usuario : null}
          aoSalvar={salvar}
          aoMudarAbertura={(valor) => {
            if (!valor && !emCurso.current && !gravada.current) {
              abrir(false);
              concluir(t("Revisão cancelada."), false);
            }
          }}
        />
      )}
    </>
  );
}
