import { bloqueioProgressivoDeConta, liberarBloqueioProgressivo } from "@/lib/auth/rate-limit";
import { zerarTentativasNoServico } from "@/lib/auth/tentativas-no-servico";

export type DesfechoDoDestravamento = "destrancado" | "ja_livre" | "falhou";

export async function destrancarLogin(userId: string, email: string): Promise<DesfechoDoDestravamento> {
  const antes = await bloqueioProgressivoDeConta(email);
  const confirmado = await liberarBloqueioProgressivo(email);
  await zerarTentativasNoServico(userId, "senha");
  if (!confirmado) return "falhou";
  return antes.bloqueado ? "destrancado" : "ja_livre";
}
