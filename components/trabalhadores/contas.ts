"use client";

import { useContas } from "@/hooks/trabalhadores/consultas";
import type { Trabalhador } from "@/lib/trabalhadores/respostas";

import { useFormato } from "./pecas";

type ComConta = Pick<Trabalhador, "nome" | "programa" | "modalidade">;

/** O login de uma pessoa só faz as tarefas dela: quem não é a dona não consegue pedir, e a tela diz antes. */
const USA_DE = "Usa a conta de {pessoa}. Só quem conectou a conta pode pedir tarefas a este trabalhador.";
const USA_DE_OUTRA = "Usa a conta de outra pessoa. Só quem conectou a conta pode pedir tarefas a este trabalhador.";

export function useContaDoTrabalhador() {
  const { t } = useFormato();
  const { data } = useContas();
  const contaDe = (x: ComConta) => {
    const iguais = (data?.contas ?? []).filter((c) => c.programa === x.programa && c.modalidade === x.modalidade);
    return iguais.find((c) => c.minha) ?? iguais[0];
  };
  const deOutraPessoa = (x: ComConta) => x.modalidade === "conta" && contaDe(x)?.minha === false;
  return {
    deOutraPessoa,
    /** Só afirma que falta conta depois de saber quais existem. */
    semConta: (x: ComConta) => data !== undefined && x.modalidade !== "simulada" && !contaDe(x),
    /** Por que esta pessoa não pode pedir, e quem pode. */
    porQueNao: (x: ComConta) => {
      const dono = contaDe(x)?.titular.nome;
      return dono ? t(USA_DE).replace("{pessoa}", () => dono) : t(USA_DE_OUTRA);
    },
    rotulo: (x: ComConta) => {
      if (!deOutraPessoa(x)) return x.nome;
      const dono = contaDe(x)?.titular.nome;
      const usa = dono ? t("usa a conta de {pessoa}").replace("{pessoa}", () => dono) : t("usa a conta de outra pessoa");
      return `${x.nome} (${usa})`;
    },
  };
}
