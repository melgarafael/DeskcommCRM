import { receberEstado } from "@/lib/trabalhadores/contas";
import { atenderExecutor } from "@/lib/trabalhadores/executor-porta";
import { estadoDoExecutorSchema } from "@/lib/trabalhadores/contratos";

export const dynamic = "force-dynamic";

/** Só o executor: segredo próprio e protocolo 1 (`lib/trabalhadores/executor-porta.ts`). */
export async function POST(req: Request): Promise<Response> {
  return atenderExecutor(req, estadoDoExecutorSchema, async (admin, estado) => {
    await receberEstado(admin, estado);
    return { ok: true };
  });
}
