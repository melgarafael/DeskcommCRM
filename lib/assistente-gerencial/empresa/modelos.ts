import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET, PATCH } from "@/app/api/v1/settings/task-plans/route";
import { planosSchema, lePlanosDoSettings } from "@/lib/tarefas/plano";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { assinarPlano } from "../assinatura-do-plano";
import { Impedimento, mudou, type ContextoPlano } from "../catalogo/preparar-plano";
import { telasDaSessao } from "./acesso";
import { pedidoDeModelos, type Modelos, type PedidoDeModelos } from "./modelos-schema";
const url = "http://localhost/api/v1/settings/task-plans";
const recusa = "Confira os modelos de tarefa existentes antes de acrescentar outros.";
export const chaveDoModelo = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
export async function lerModelos(c: ContextoPlano) {
  const telas = await telasDaSessao(c);
  if (!telas.has("/app/tasks/planos") || !telas.has("/app/tasks")) throw new Impedimento(recusa);
  // A rota só devolve modelos válidos. Recusar se o PATCH integral apagaria uma linha antiga.
  const { data, error } = await c.db
    .from("organizations")
    .select("settings")
    .eq("id", c.org)
    .single();
  if (error || !data) throw new Impedimento(recusa);
  const bruto = (data.settings as { task_plans?: unknown } | null)?.task_plans ?? [];
  const validos = planosSchema.safeParse(bruto);
  if (!validos.success || hashDoCorpo(validos.data) !== hashDoCorpo(bruto))
    throw new Impedimento(recusa);
  const r = await GET(new NextRequest(url));
  if (!r.ok) throw new Impedimento(recusa);
  const lista = lePlanosDoSettings({ task_plans: bruto });
  const estado = hashDoCorpo(lista);
  if (estado !== hashDoCorpo((await r.json()).data.planos)) throw new Impedimento(mudou);
  return { bruto: validos.data, estado };
}
function incluir(
  atuais: Awaited<ReturnType<typeof lerModelos>>["bruto"],
  modelos: Modelos["modelos"],
) {
  const nomes = new Set(atuais.map((m) => chaveDoModelo(m.nome)));
  for (const m of modelos) {
    if (nomes.has(chaveDoModelo(m.nome)))
      throw new Impedimento(
        "Há nomes de modelos repetidos. Escolha nomes diferentes ou use o modelo existente.",
      );
    nomes.add(chaveDoModelo(m.nome));
  }
  const planos = planosSchema.parse([
    ...atuais,
    ...modelos.map((m) => ({
      ...m,
      passos: m.passos.map((p, i) => ({ ...p, ordem: i + 1, atribuir_a: "dono_do_lead" })),
    })),
  ]);
  return { planos, esperado: hashDoCorpo(lePlanosDoSettings({ task_plans: planos })) };
}
export async function proporModelos(c: ContextoPlano, pedido: PedidoDeModelos) {
  const modelos = pedidoDeModelos.parse(pedido).modelos.map((m) => ({ ...m, id: randomUUID() }));
  const { bruto, estado } = await lerModelos(c);
  const { esperado } = incluir(bruto, modelos);
  const passo: Modelos = {
    tipo: "modelos_de_tarefas",
    id: randomUUID(),
    instante: new Date().toISOString(),
    base: estado,
    esperado,
    modelos,
  };
  return assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos: [passo],
    vence: new Date(Date.now() + 900000).toISOString(),
  });
}
export async function revisarModelos(c: ContextoPlano, p: Modelos, incerto: boolean) {
  const { estado } = await lerModelos(c);
  if (estado !== p.base && !(incerto && estado === p.esperado)) throw new Impedimento(mudou);
}
export async function salvarModelos(c: ContextoPlano, p: Modelos, antes: () => Promise<void>) {
  const { bruto, estado } = await lerModelos(c);
  if (estado !== p.base) throw new Impedimento(mudou);
  const { planos, esperado } = incluir(bruto, p.modelos);
  if (esperado !== p.esperado) throw new Impedimento(mudou);
  await antes();
  const res = await PATCH(
    new NextRequest(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ planos }),
    }),
  );
  if (!res.ok) throw new Impedimento(recusa);
}
export async function conferirModelos(c: ContextoPlano, p: Modelos) {
  const { estado } = await lerModelos(c);
  if (p.esperado !== estado) throw new Impedimento(mudou);
  return { id: p.id, versao: p.instante, estado };
}
