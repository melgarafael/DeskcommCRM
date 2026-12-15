/**
 * O IDIOMA DA JANELA DO CHAT NO SITE.
 *
 * Quem abre a janela é o visitante do site do cliente, sem sessão e sem escolha de idioma: a
 * janela fala o idioma da ORGANIZAÇÃO (`organizations.locale`). Uma loja em Portugal atende em
 * português europeu ("Escreva a sua mensagem"), não no do Brasil ("Digite sua mensagem").
 *
 * Duas metades, e as duas passam por `traduzir`:
 *
 *   - o HTML que `montarJanela` escreve (aviso, campo de texto, botão);
 *   - as frases do script `public/webchat-janela.js`, que não tem como importar o dicionário. O
 *     servidor manda as traduções em `#webchat-config.textos`, com a frase em português do Brasil
 *     como chave, e o script as lê por `t("…")`. A lista abaixo é a mesma do script: o teste
 *     `tests/unit/webchat-janela-idioma.test.ts` lê o arquivo e reprova quando uma `t("…")` nova
 *     não está aqui, ou quando uma daqui não está lá.
 *
 * `pt-BR` devolve a frase igual, e `textos` sai vazio: a janela de quem não é de outro idioma não
 * muda em nada.
 */
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/** As frases que o script da janela passa por `t("…")`, escritas como estão lá. */
export const FRASES_DO_SCRIPT_DA_JANELA = [
  "(obrigatório)",
  "A mensagem passou de {limite} caracteres. Encurte o texto para enviar.",
  "Aceitar e continuar",
  "Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por",
  "Chat indisponível",
  "Conectando…",
  "Confira os dados e tente de novo.",
  "Continuar",
  "Digite uma mensagem para enviar.",
  "E-mail em formato inválido.",
  "Estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que voltarmos.",
  "Estamos fora do horário de atendimento. Voltamos às {hora} de {data} (no horário do seu aparelho).",
  "Fechar chat",
  "Informe seu e-mail.",
  "Informe seu nome.",
  "Informe seu telefone.",
  "Muitas mensagens em pouco tempo. Vou tentar de novo em instantes.",
  "Nome muito longo: máximo de 120 caracteres.",
  "Não consegui enviar. Tente de novo.",
  "Política de privacidade",
  "Recebemos sua mensagem. Nossa equipe responde por aqui.",
  "Reconectando…",
  "Sem conexão. Tente de novo.",
  "Seu e-mail",
  "Seu nome",
  "Seu telefone",
  "Use o telefone com + e o código do país, por exemplo +55 11 99999-9999.",
  "enviada",
  "enviando",
  "não enviada — tentar de novo",
  "o responsável por este site",
] as const;

/**
 * As traduções que o script recebe: só as frases que mudam no idioma. Em `pt-BR`, e em idioma sem
 * nenhuma tradução destas frases, sai vazio.
 */
export function textosDoScriptDaJanela(idioma: Idioma): Record<string, string> {
  const textos: Record<string, string> = {};
  for (const frase of FRASES_DO_SCRIPT_DA_JANELA) {
    const traduzida = traduzir(frase, idioma);
    if (traduzida !== frase) textos[frase] = traduzida;
  }
  return textos;
}
