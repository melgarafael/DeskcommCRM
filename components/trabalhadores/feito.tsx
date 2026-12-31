"use client";

import Link from "next/link";

import type { ItemDaProposta } from "@/lib/trabalhadores/respostas";

import { useFormato } from "./pecas";

type Feito = NonNullable<ItemDaProposta["feito"]>;

/** Onde cada coisa se abre. Tarefa, anotação, tipo de agendamento e horário não têm página própria: abre a lista. */
export const ONDE_ABRE: Record<string, { rotulo: string; href: (f: Feito) => string | null }> = {
  agente: { rotulo: "Abrir o agente", href: (f) => `/app/ai/agents/${f.id}` },
  funil: { rotulo: "Abrir o funil", href: (f) => `/app/pipelines/${f.id}` },
  etapa: { rotulo: "Abrir o funil", href: (f) => f.funil_id && `/app/pipelines/${f.funil_id}` },
  negocio: { rotulo: "Abrir o negócio", href: (f) => `/app/leads/${f.id}` },
  fluxo_de_retorno: { rotulo: "Abrir o retorno", href: (f) => `/app/ai/followups/${f.id}` },
  inscricao: { rotulo: "Abrir a sequência do cliente", href: (f) => `/app/ai/followups/enrollments/${f.id}` },
  tarefa_humana: { rotulo: "Abrir as tarefas", href: () => "/app/tasks" },
  anotacao: { rotulo: "Abrir a memória da empresa", href: () => "/app/ai/memory" },
  tipo_de_agendamento: { rotulo: "Abrir os tipos de agendamento", href: () => "/app/settings/tenant/agenda" },
  jornada: { rotulo: "Abrir os horários da equipe", href: () => "/app/team?aba=atendimento" },
};

/** O que o item deixou no sistema. Alvo que saiu do alcance (contato pessoal, apagado) não ganha link. */
export function AbrirFeito({ item: i }: { item: ItemDaProposta }) {
  const { t } = useFormato();
  const sobrou = i.motivo === "ficou_pela_metade";
  if (!(i.situacao === "aplicado" || sobrou || i.motivo === "nao_da_para_saber") || !i.feito || (i.alvo_id && !i.alvo_rotulo)) return null;
  const onde = Object.hasOwn(ONDE_ABRE, i.feito.tipo) ? ONDE_ABRE[i.feito.tipo] : undefined;
  const href = onde?.href(i.feito);
  if (!onde || !href) return null;
  const link = (
    <Link href={href} className="inline-block text-sm underline underline-offset-4">
      {t(onde.rotulo)}
      {i.alvo_rotulo ? <span className="sr-only">{` · ${i.alvo_rotulo}`}</span> : null}
    </Link>
  );
  const oQue = !sobrou ? null
    : i.feito.tipo === "funil" ? t("O funil existe, mas sem as etapas pedidas.")
    : i.feito.tipo === "etapa" ? t("A etapa existe, mas sem todos os ajustes pedidos.")
    : null;
  return oQue ? (
    <div className="space-y-1">
      <p className="text-sm">{oQue}</p>
      {link}
    </div>
  ) : (
    link
  );
}
