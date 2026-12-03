import { valorDaInstalacao } from "@/lib/instalacao/config";
import { logger } from "@/lib/logger";

import { CHAVE_ATALHOS_DO_MENU, atalhosDoValor, type AtalhoDoMenu } from "./atalhos-do-menu";

const TTL_MEMO_MS = 30_000;
type Memo = { readonly atalhos: AtalhoDoMenu[]; readonly expiraEm: number };
type EstadoGlobal = typeof globalThis & {
  __atalhosDoMenuDaInstalacao?: Memo;
  __geracaoAtalhosDoMenuDaInstalacao?: number;
};

/**
 * Leitura memoizada por 30 s, com invalidação por geração — o mesmo mecanismo
 * do CSS da instalação. Roda em TODA tela de `/app` (o layout a dispara dentro
 * do `Promise.all`), então custa uma consulta a cada 30 s, não uma por render.
 * A ação de gravar chama `invalidarAtalhosDoMenu()`; a geração impede que uma
 * leitura em voo, iniciada antes da escrita, ressuscite o valor antigo.
 *
 * Nunca rejeita: falha do banco vira lista vazia (o menu sem atalhos) e fica
 * FORA do memo, para uma queda de transporte não virar fato por 30 s.
 */
export async function atalhosDoMenu(): Promise<AtalhoDoMenu[]> {
  const global = globalThis as EstadoGlobal;
  const atual = global.__atalhosDoMenuDaInstalacao;
  if (atual && atual.expiraEm > Date.now()) return atual.atalhos;
  const geracao = global.__geracaoAtalhosDoMenuDaInstalacao ?? 0;
  try {
    const { valor, fonte } = await valorDaInstalacao(CHAVE_ATALHOS_DO_MENU);
    // Só o banco vale: não há variável de ambiente para isto.
    const atalhos = atalhosDoValor(fonte === "banco" ? valor : null);
    if ((global.__geracaoAtalhosDoMenuDaInstalacao ?? 0) === geracao) {
      global.__atalhosDoMenuDaInstalacao = { atalhos, expiraEm: Date.now() + TTL_MEMO_MS };
    }
    return atalhos;
  } catch (erro) {
    logger.warn("atalhos do menu: leitura falhou — menu sem atalhos", {
      chave: CHAVE_ATALHOS_DO_MENU,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return [];
  }
}

export function invalidarAtalhosDoMenu(): void {
  const global = globalThis as EstadoGlobal;
  global.__geracaoAtalhosDoMenuDaInstalacao = (global.__geracaoAtalhosDoMenuDaInstalacao ?? 0) + 1;
  delete global.__atalhosDoMenuDaInstalacao;
}
