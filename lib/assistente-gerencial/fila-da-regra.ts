import "server-only";
import { Impedimento, type ContextoPlano } from "./preparar-plano";

export async function eventosPendentesDaRegra(c: ContextoPlano, evento: string) {
  const { count } = await c.db
    .from("event_log")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", c.org)
    .eq("event_type", evento)
    .in("status", ["pending", "processing"])
    .not("consumed_by", "cs", "{automation-rules}")
    .throwOnError();
  if (count == null) throw new Impedimento("Não consegui conferir a fila de eventos desta regra.");
  return count;
}
