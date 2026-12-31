import { receberFim } from "@/lib/trabalhadores/executor";
import { atenderExecutor } from "@/lib/trabalhadores/executor-porta";
import { encerrarSchema } from "@/lib/trabalhadores/contratos";

export const dynamic = "force-dynamic";

/** Só o executor: segredo próprio e protocolo 1 (`lib/trabalhadores/executor-porta.ts`). */
export async function POST(req: Request): Promise<Response> {
  return atenderExecutor(req, encerrarSchema, async (admin, corpo, requestId) => ({ situacao: await receberFim(admin, corpo, requestId) }));
}
