/**
 * QUEM PODE PUBLICAR RESPOSTA EM PÚBLICO — a regra do desenho social (#891).
 *
 * Comentário público e mensagem direta têm consequências diferentes: a resposta
 * pública aparece assinada pela empresa para todo mundo, não só para quem
 * escreveu. Por isso a decisão registrada para redes sociais é que publicar em
 * público fica com **gerente para cima** — o mesmo papel que já administra o
 * time e as configurações de IA. Atendente e observador podem ler a conversa na
 * Inbox e responder em privado, mas não falam em nome da empresa em público.
 *
 * O módulo é puro de propósito: a tela e a rota perguntam a MESMA função, e a
 * regra não vira `if (role === ...)` copiado em cada lugar. Quem precisa de
 * gate de HTTP usa `requireRole("manager", ...)`, que aplica MFA e 403; esta
 * função é para o campo informativo do payload e para a regra de escopo sobre
 * um papel já resolvido (ver `roleAtLeast` em `@/lib/auth/types`).
 */
import { roleAtLeast, type Role } from "@/lib/auth/types";

/** Papel mínimo para publicar uma resposta pública de comentário. */
export const PAPEL_MINIMO_DA_PUBLICACAO_PUBLICA: Role = "manager";

export function podePublicarEmPublico(papel: Role | string | null | undefined): boolean {
  return roleAtLeast(papel, PAPEL_MINIMO_DA_PUBLICACAO_PUBLICA);
}
