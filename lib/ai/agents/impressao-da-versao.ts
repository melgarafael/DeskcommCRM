/**
 * A IMPRESSÃO DO CONTEÚDO DE UMA VERSÃO — o que "publica-se o que foi visto"
 * compara.
 *
 * `ai_agent_versions` não tem `updated_at`: um rascunho regravado no lugar (pela
 * tela, por outra aba, por um aplicativo conectado) não deixa marca de quando
 * mudou. A caixa de publicar mostra o rascunho que a página carregou; a
 * impressão é calculada no SERVIDOR sobre essa mesma linha, viaja com o clique
 * e é recalculada sobre a linha atual antes de publicar (`publicarVersao`).
 *
 * Entra na impressão o CONTEÚDO da versão: os campos de `LinhaDaVersao`, os
 * mesmos que um rascunho clonado carrega e os únicos que salvar um rascunho
 * grava. Ficam de fora a identidade e o ciclo de vida da linha (id, número,
 * estado, datas, quem criou) — publicar muda vários deles, e nenhum muda o que
 * o agente faz. A decisão de CADA coluna da tabela é cobrada contra o
 * `baseline.sql` em `impressao-da-versao.test.ts`: coluna nova sem decisão
 * reprova.
 */
import { createHash } from "node:crypto";

import { linhaDoRascunhoClonado, type LinhaDaVersao } from "./linha-da-versao";
import { textoEstavel } from "./mesmo-rascunho";

export function impressaoDaVersao(linha: LinhaDaVersao): string {
  // `textoEstavel`: a ordem das chaves do `jsonb` e "nulo × ausente" não mudam a
  // impressão — o mesmo conteúdo lido duas vezes dá o mesmo texto.
  return createHash("sha256").update(textoEstavel(linhaDoRascunhoClonado(linha))).digest("hex");
}
