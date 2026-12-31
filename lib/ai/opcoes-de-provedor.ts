/**
 * AS OPÇÕES DE UM SELETOR DE PROVEDOR — a lista que esta instalação OFERECE mais
 * o valor que já está GRAVADO (#5910).
 *
 * ## O defeito que este módulo fecha
 *
 * Um `<Select value={...}>` só desenha texto quando o valor salvo casa com uma
 * das opções. A lista de Provedores › Modelo padrão é a que o GET devolve —
 * `PROVEDORES` filtrado por `provedorOferecido`, que deixa a assinatura do
 * ChatGPT de fora quando o módulo `login_codex` está desligado. Organização com
 * `settings.llm.provider = "openai-assinatura"` (gravado quando o módulo estava
 * ligado, ou num servidor onde ele foi desligado depois) abria a caixa
 * "Provedor" EM BRANCO: o modelo salvo aparecia do lado, com o aviso do
 * catálogo, e nada dizia de qual provedor ele vinha.
 *
 * Não era só cosmético: os pontos de segundo plano (ouvir áudio, ver imagem) não
 * usam a assinatura, e quem administrava levou tempo para achar a causa porque a
 * tela não mostrava o provedor.
 *
 * ## A regra, e por que ela é uma função só
 *
 * O onboarding já fazia a conta certa (`PROVEDORES.filter(p => p.id !==
 * PROVEDOR_POR_ASSINATURA || p.id === provedor)`): a assinatura não é oferecida
 * ali — ela não se cola, conecta-se pelo login — mas o valor ATUAL não pode
 * desaparecer. Esta é a mesma decisão, escrita UMA vez, para os seletores que
 * usam o vocabulário (`PROVEDORES`) e para os que usam a lista do servidor
 * (`dados.provedores`). Duas cópias da regra divergem na primeira mudança; esta
 * já divergiu uma vez.
 *
 * ## O que ela NÃO faz
 *
 *  - não acrescenta provedor à lista de quem se pode ESCOLHER: a opção extra é o
 *    valor atual, e quem decide se ele continua gravável é o servidor (o PATCH
 *    responde 422 `provedor_desligado` para a assinatura com o módulo fora);
 *  - não mexe no que está gravado nem migra `settings.llm`;
 *  - não inventa rótulo: nome de gente vem do vocabulário, e um id que ele não
 *    conhece aparece CRU. Feio é melhor que em branco — em branco é o defeito.
 *
 * Mora fora de `./pontos/` porque o vocabulário puro e a leitura do banco vivem
 * lá, e este arquivo é a régua de EXIBIÇÃO: componente de cliente importa daqui
 * sem arrastar sessão nem cliente de banco para o bundle.
 */
import { rotuloDoProvedor } from "./pontos/provedores";

export interface OpcaoDeProvedor {
  id: string;
  rotulo: string;
  /**
   * `true` = a instalação oferece este provedor (é escolha possível).
   * `false` = é o valor JÁ GRAVADO que a instalação não oferece mais; aparece
   * para a caixa não mentir, não para ser escolhido de novo.
   */
  oferecido: boolean;
}

/** Só o que a função precisa de cada provedor: o id e o nome de gente. */
export interface ProvedorParaEscolha {
  id: string;
  rotulo: string;
}

/**
 * A lista de opções do seletor: as oferecidas, na ordem em que vieram, e — se o
 * valor gravado não estiver entre elas — ele no fim, pelo NOME do vocabulário ou
 * pelo id cru.
 *
 * `gravado` vazio (`null`, `undefined` ou só espaço) não gera opção fantasma:
 * instalação sem padrão escolhido continua com o placeholder.
 */
export function opcoesDeProvedor(
  oferecidos: readonly ProvedorParaEscolha[],
  gravado: string | null | undefined,
): OpcaoDeProvedor[] {
  const opcoes: OpcaoDeProvedor[] = oferecidos.map((p) => ({
    id: p.id,
    rotulo: p.rotulo,
    oferecido: true,
  }));

  const atual = (gravado ?? "").trim();
  if (atual === "") return opcoes;
  if (opcoes.some((o) => o.id === atual)) return opcoes;

  return [...opcoes, { id: atual, rotulo: rotuloDoProvedor(atual) ?? atual, oferecido: false }];
}
