import { repassar } from "@/lib/trabalhadores/executor-repasse";

export const dynamic = "force-dynamic";
export const maxDuration = 800;

/** Só o executor, com execução por chave aberta: destino e modelo são fixos. */
export async function POST(req: Request): Promise<Response> {
  return repassar(req, "anthropic/v1/messages/count_tokens");
}
