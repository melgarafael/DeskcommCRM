/**
 * Quem vê os recados (desenho: C8) — uma função só, usada pela faixa, pelo ícone
 * do cabeçalho, pelo cartão do hub, pela página e pelas rotas.
 *
 * Só o dono da instalação: platform admin com escopo `full` (a régua de escrita
 * de `escreveComoPlatformAdmin`), fora de sessão de suporte — ali ele está dentro
 * da tela de um cliente. E só com o canal ativo: sem chave pública, ninguém vê.
 */
import type { AuthUser } from "@/lib/auth/types";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaInstalacaoOuErro } from "@/lib/branding/instalacao";
import { REGUA_DO_PRODUTO } from "@/lib/branding/regua-do-produto";
import { camadaDaInstalacao, camadaDoAmbiente, resolverMarca } from "@/lib/branding/resolve";
import { env } from "@/lib/env";

import { canalAtivo } from "./chaves";

export function podeVerRecados(user: Pick<AuthUser, "is_platform_admin" | "platform_admin_scope" | "support">): boolean {
  return canalAtivo() && escreveComoPlatformAdmin(user) && !user.support;
}

/**
 * A instalação tem marca própria? Falha FECHADA: marca que não pôde ser lida conta
 * como própria. Com marca própria, oportunidade nenhuma aparece (decisão D1, na
 * recomendação: os avisos continuam).
 *
 * O sinal é a heurística que já existe — nome ou logo diferentes do padrão. Quem
 * troca só a cor conta como marca do produto.
 */
export async function temMarcaPropria(): Promise<boolean> {
  const leitura = await marcaDaInstalacaoOuErro();
  if (leitura === "erro") return true;
  const marca = resolverMarca([camadaDaInstalacao(leitura), camadaDoAmbiente(env)], REGUA_DO_PRODUTO);
  return !marcaEhADoProduto(marca);
}
