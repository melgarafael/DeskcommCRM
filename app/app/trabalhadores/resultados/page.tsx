import { z } from "zod";

import { Resultados } from "@/components/trabalhadores/Resultados";

import { portaDosTrabalhadores } from "../_porta";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ tarefa?: string | string[] }> }) {
  await portaDosTrabalhadores();
  const tarefa = z.uuid().safeParse((await searchParams).tarefa);
  return <Resultados tarefaId={tarefa.success ? tarefa.data : undefined} />;
}
