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

/**
 * As frases que o script passa por `t("…")`, escritas como estão lá. Tabela, e não lista, para
 * `traduzir(FRASES[id])` ser resolvida pela catraca de tradução (`i18n-espanhol-cobre-a-tela`),
 * que então exige a tradução em espanhol de cada uma.
 */
const FRASES = {
  obrigatorio: "(obrigatório)",
  mensagemLonga: "A mensagem passou de {limite} caracteres. Encurte o texto para enviar.",
  aceitar: "Aceitar e continuar",
  avisoDeDados: "Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por",
  indisponivel: "Chat indisponível",
  conectando: "Conectando…",
  confiraOsDados: "Confira os dados e tente de novo.",
  continuar: "Continuar",
  mensagemVazia: "Digite uma mensagem para enviar.",
  emailInvalido: "E-mail em formato inválido.",
  foraDoHorario: "Estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que voltarmos.",
  foraDoHorarioComVolta: "Estamos fora do horário de atendimento. Voltamos às {hora} de {data} (no horário do seu aparelho).",
  fechar: "Fechar chat",
  faltaEmail: "Informe seu e-mail.",
  faltaNome: "Informe seu nome.",
  faltaTelefone: "Informe seu telefone.",
  muitasMensagens: "Muitas mensagens em pouco tempo. Vou tentar de novo em instantes.",
  nomeLongo: "Nome muito longo: máximo de 120 caracteres.",
  falhaNoEnvio: "Não consegui enviar. Tente de novo.",
  politica: "Política de privacidade",
  semAgente: "Recebemos sua mensagem. Nossa equipe responde por aqui.",
  reconectando: "Reconectando…",
  semConexao: "Sem conexão. Tente de novo.",
  rotuloEmail: "Seu e-mail",
  rotuloNome: "Seu nome",
  rotuloTelefone: "Seu telefone",
  telefoneBrInvalido: "Confira o telefone: DDD e número, por exemplo (11) 99999-9999.",
  telefoneBrDica: "Com DDD. De outro país? Comece com + e o código do país.",
  telefoneInvalido: "Use o telefone com + e o código do país, por exemplo +55 11 99999-9999.",
  digitando: "digitando…",
  enviada: "enviada",
  enviando: "enviando",
  naoEnviada: "não enviada — tentar de novo",
  limiteDoDia: "Este chat atingiu o limite de mensagens de hoje. Volte amanhã.",
  verificacao: "Confirme que você não é um robô para enviar. A verificação é feita pela Cloudflare.",
  verificacaoFalhou: "Não consegui confirmar a verificação. Tente de novo.",
  responsavel: "o responsável por este site",
} as const;

export const FRASES_DO_SCRIPT_DA_JANELA: readonly string[] = Object.values(FRASES);

/**
 * As traduções que o script recebe: só as frases que mudam no idioma. Em `pt-BR`, e em idioma sem
 * nenhuma tradução destas frases, sai vazio.
 */
export function textosDoScriptDaJanela(idioma: Idioma): Record<string, string> {
  const textos: Record<string, string> = {};
  for (const id of Object.keys(FRASES) as (keyof typeof FRASES)[]) {
    const traduzida = traduzir(FRASES[id], idioma);
    if (traduzida !== FRASES[id]) textos[FRASES[id]] = traduzida;
  }
  return textos;
}
