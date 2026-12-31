import { z } from "zod";

import { NovaTarefa } from "@/components/trabalhadores/NovaTarefa";
import { TIPOS_DE_VINCULO } from "@/lib/trabalhadores/contratos";

import { portaDosTrabalhadores } from "../_porta";

export const dynamic = "force-dynamic";

/** Outra tela pode abrir a tarefa já preenchida. Parâmetro inválido é ignorado, não derruba a página. */
const inicialSchema = z.object({
  pedido: z.string().max(8000).optional().catch(undefined),
  tipo: z.enum(["investigar", "preparar", "executar", "contribuir"]).optional().catch(undefined),
  de: z.iso.date().optional().catch(undefined),
  ate: z.iso.date().optional().catch(undefined),
  depende_de: z.uuid().optional().catch(undefined),
  vinculo: z.enum(TIPOS_DE_VINCULO).optional().catch(undefined),
  alvo: z.uuid().optional().catch(undefined),
  trabalhador: z.uuid().optional().catch(undefined),
});

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await portaDosTrabalhadores();
  const { vinculo, alvo, ...inicial } = inicialSchema.parse(await searchParams);
  return (
    <NovaTarefa
      inicial={{ ...inicial, ...(vinculo && alvo ? { vinculo: { tipo: vinculo, alvo_id: alvo } } : {}) }}
    />
  );
}
