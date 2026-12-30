"use client";

import { useRef, useState } from "react";
import { FormularioDeTarefa } from "@/app/app/tasks/_components/FormularioDeTarefa";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { tipoDeFalha } from "@/lib/api/retentativa";
import { apiClient } from "@/lib/api/client";
import type {
  RascunhoDeTarefa,
  VinculoDaTarefa,
} from "@/lib/assistente-gerencial/rascunho-de-tarefa";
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
  concluir: (texto: string, gravada: boolean, vinculo?: string) => void;
}) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const cache = useQueryClient();
  const gravada = useRef(false);
  const [aberto, abrir] = useState(false);
  const emCurso = useRef(false);
  const [escolha, selecionar] = useState<VinculoDaTarefa | null>(null);
  function rotulo(item: VinculoDaTarefa) {
    const repetido = proposta.opcoes?.some(
      (outro) => outro !== item && outro.contato === item.contato && outro.negocio === item.negocio,
    );
    return [item.contato, item.negocio, repetido && (item.lead_id ?? item.contact_id).slice(0, 8)]
      .filter(Boolean)
      .join(" · ");
  }
  async function salvar(entrada: NovaTarefa) {
    if (emCurso.current) return;
    emCurso.current = true;
    try {
      const criada = await apiClient
        .post<{ data: { task: Tarefa } }>(
          "/api/v1/assistente-gerencial/tarefa",
          escolha ? { ...entrada, vinculo: escolha } : entrada,
          {
            idempotencyKey: chave,
            headers: { "x-assistente-empresa": organizacao, "x-assistente-usuario": usuario },
          },
        )
        .catch((erro: unknown) => {
          if (erro instanceof ApiError && erro.code === "idempotency_conflict") {
            throw new Error(
              t(
                "Uma tarefa pode ter sido criada com os dados anteriores. Confira a lista de tarefas antes de fazer outro pedido.",
              ),
              { cause: erro },
            );
          }
          const falha = tipoDeFalha(erro);
          if (falha !== "tempo_esgotado" && falha !== "sem_conexao") throw erro;
          throw new Error(
            t(
              "A confirmação não chegou. Confira em Tarefas ou tente salvar de novo neste mesmo formulário, sem alterar os campos.",
            ),
            { cause: erro },
          );
        });
      gravada.current = true;
      void cache.invalidateQueries({ queryKey: ["crm_tasks"] });
      if (escolha?.lead_id) void cache.invalidateQueries({ queryKey: ["board"] });
      const id = criada.data.task.id;
      let vinculoConferido: string | undefined;
      let recibo = t("Tarefa gravada. Confira os dados na lista de tarefas.");
      try {
        const { data } = await apiClient.get<{ data: { tasks: Tarefa[] } }>(
          "/api/v1/tasks?id=" + encodeURIComponent(id),
        );
        const salva = data.tasks.find(
          (item) => item.id === id && item.organization_id === organizacao,
        );
        if (
          salva &&
          ((salva.contact_id ?? null) !== (entrada.contact_id ?? null) ||
            (salva.lead_id ?? null) !== (entrada.lead_id ?? null) ||
            (escolha?.lead_id &&
              (salva.lead?.id !== escolha.lead_id ||
                salva.lead.contact_id !== escolha.contact_id ||
                salva.lead.title !== escolha.negocio)))
        ) {
          recibo = t(
            "Tarefa gravada, mas o vínculo não foi confirmado. Confira a tarefa antes de repetir.",
          );
        } else if (salva) {
          if (escolha) vinculoConferido = rotulo(escolha);
          recibo = [
            t("Tarefa conferida após salvar."),
            salva.title,
            salva.description,
            salva.due_date && new Date(salva.due_date).toLocaleString(tagIdioma),
            salva.assigned_to === usuario && t("Atribuída a mim"),
          ]
            .filter(Boolean)
            .join(" · ");
        }
      } catch {
        // A criação já foi confirmada. Uma falha na leitura não deve oferecer novo envio.
      }
      if (vinculoConferido) concluir(recibo, true, vinculoConferido);
      else concluir(recibo, true);
    } finally {
      emCurso.current = false;
    }
  }
  return (
    <>
      {proposta.opcoes ? (
        <div className="mt-2 grid gap-2">
          {proposta.opcoes.map((item) => (
            <Button
              key={item.lead_id ?? item.contact_id}
              type="button"
              variant="outline"
              className="h-auto min-h-11 min-w-0 justify-start py-2 text-left [overflow-wrap:anywhere] whitespace-normal"
              onClick={() => {
                selecionar(item);
                abrir(true);
              }}
            >
              {rotulo(item)}
            </Button>
          ))}
        </div>
      ) : (
        <Button type="button" variant="secondary" onClick={() => abrir(true)}>
          {t("Revisar tarefa")}
        </Button>
      )}
      {aberto && (
        <FormularioDeTarefa
          aberto
          sugestao={{
            ...proposta,
            vinculo: escolha ? rotulo(escolha) : t("Sem vínculo com contato ou negócio"),
          }}
          contactId={escolha?.contact_id}
          leadId={escolha?.lead_id}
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
