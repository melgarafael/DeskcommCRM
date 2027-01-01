"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { useAuth, useCapacidadesLigadas } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { ROLE_RANK } from "@/lib/auth/types";

/** De cada tela, o que se pede. Sem `pedido`, a porta leva à fila de decisões. */
const PORTAS = {
  agenda: {
    rotulo: "Pedir à equipe de IA",
    tipo: "preparar",
    pedido: "Prepare os tipos de agendamento e os horários de atendimento que faltam na nossa agenda.",
  },
  retornos: {
    rotulo: "Pedir à equipe de IA",
    tipo: "preparar",
    pedido: "Prepare um retorno para quem não respondeu ao orçamento.",
  },
  metricas: {
    rotulo: "Pedir à equipe de IA",
    tipo: "investigar",
    pedido: "O que mais pesou nos nossos números neste período, e o que dá para melhorar?",
  },
  relatorio: {
    rotulo: "Investigar este dia com a equipe de IA",
    tipo: "investigar",
    pedido: "O que explica o resultado deste dia, e o que precisa de atenção?",
  },
  evolucao: { rotulo: "Decidir as melhorias que esperam por você", tipo: "", pedido: "" },
} as const;

interface Props {
  de: keyof typeof PORTAS;
  /** Relatório do dia: a tarefa nasce com o mesmo período e ligada a ele. */
  relatorio?: { id: string; dia: string };
  /** Dias civis, os dois inclusivos: a tarefa nasce com o período que a pessoa está vendo. */
  periodo?: { de: string; ate: string };
  className?: string;
}

/** A porta da equipe de IA em outras telas. Some quando o módulo está desligado ou a pessoa não é gerente. */
export function PedirAEquipe(props: Props) {
  return useCapacidadesLigadas().includes("trabalhadores") ? <Porta {...props} /> : null;
}

function Porta({ de, relatorio, periodo, className }: Props) {
  const t = useT();
  const papel = useAuth().activeOrg?.role;
  if (!papel || ROLE_RANK[papel] < ROLE_RANK.manager) return null;
  const porta = PORTAS[de];
  const campos = new URLSearchParams({
    tipo: porta.tipo,
    pedido: t(porta.pedido),
    ...periodo,
    ...(relatorio ? { de: relatorio.dia, ate: relatorio.dia, vinculo: "relatorio_do_dia", alvo: relatorio.id } : {}),
  });
  return (
    <div className={className}>
      <Button asChild variant="outline" size="sm">
        <Link href={porta.pedido ? `/app/trabalhadores/nova?${campos}` : "/app/trabalhadores/aprovacoes"}>
          {t(porta.rotulo)}
        </Link>
      </Button>
    </div>
  );
}
