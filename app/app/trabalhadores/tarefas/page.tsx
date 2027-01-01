import { Tarefas } from "@/components/trabalhadores/Tarefas";
import { FILTROS_DE_TAREFA, type FiltroDeTarefa } from "@/lib/trabalhadores/respostas";

import { portaDosTrabalhadores } from "../_porta";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string | string[]; ver?: string | string[] }>;
}) {
  await portaDosTrabalhadores();
  const { filtro, ver } = await searchParams;
  return (
    <Tarefas
      filtro={FILTROS_DE_TAREFA.find((f): f is FiltroDeTarefa => f === filtro) ?? "todas"}
      ver={ver === "quadro" ? "quadro" : "lista"}
    />
  );
}
