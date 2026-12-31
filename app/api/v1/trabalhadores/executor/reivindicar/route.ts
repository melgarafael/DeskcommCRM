import { reivindicar, reivindicarSchema } from "@/lib/trabalhadores/executor";
import { atenderExecutor } from "@/lib/trabalhadores/executor-porta";

export const dynamic = "force-dynamic";

/** Só o executor: segredo próprio e protocolo 1 (`lib/trabalhadores/executor-porta.ts`). */
export async function POST(req: Request): Promise<Response> {
  return atenderExecutor(req, reivindicarSchema, async (admin, corpo, requestId) => ({ trabalho: await reivindicar(admin, corpo, requestId) }));
}
