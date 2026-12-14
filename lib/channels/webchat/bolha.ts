/**
 * A aparência da BOLHA do chat no site: o que `GET /api/v1/webchat/bolha/<chave>` devolve.
 *
 * A bolha roda no site do cliente (`public/webchat.js`), fora do iframe, e o código colado no
 * site só leva a chave, o formato e a posição. Para a bolha saber a frase, a imagem e a cor sem
 * ninguém trocar o código já colado, ela pergunta a esta rota. Por isso o que sai daqui é
 * ESTRITAMENTE aparência (da bolha, mais o sim ou não de a janela ter tema): nenhum outro campo da configuração (coleta, aberturas, teto, pausa),
 * nada da organização, nada da conexão. A lista de campos é fechada nesta função, não um recorte
 * do objeto de configuração: campo novo no schema não vaza de carona.
 *
 * Função PURA: não lê banco nem env.
 *
 * Sem `bolha` no tema (ou com `bolha: {}`), tudo sai `null` e a bolha fica como sempre
 * foi: cinza, com "Chat". A `cor` do chat só vale para a bolha quando há tema de bolha; sem isso,
 * quem já tinha `cor` configurada veria a bolha mudar sem ter pedido.
 */
import type { ConfiguracaoDoChat, TemaDoChat } from "./config";
import { temaDaJanela } from "./janela-html";
import { textoSobreCor } from "./texto-sobre-cor";

export interface AparenciaDaBolha {
  /** A frase da pílula, ou `null` para o "Chat" de sempre. */
  texto: string | null;
  /** A imagem do botão (https), ou `null`. */
  imagem_url: string | null;
  /** O fundo da pílula, ou `null` para o cinza de sempre. */
  cor: string | null;
  /** A cor do texto sobre `cor`: a escolha do tema, ou o cálculo de contraste. `null` quando `cor` é `null`. */
  cor_texto: string | null;
  /**
   * A janela desta conexão tem tema? É o que deixa a bolha abrir o quadro já no tamanho e com
   * os cantos do tema, antes de a janela carregar e avisar por conta própria. Só o sim ou não:
   * nenhum campo do tema da janela sai por aqui.
   */
  janela_com_tema: boolean;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

const SEM_BOLHA = { texto: null, imagem_url: null, cor: null, cor_texto: null };

function hexOuNulo(valor: unknown): string | null {
  return typeof valor === "string" && HEX.test(valor) ? valor : null;
}

export function aparenciaDaBolha(config: ConfiguracaoDoChat, tema: TemaDoChat): AparenciaDaBolha {
  const janela_com_tema = temaDaJanela(config, tema) !== null;
  const bolha = tema.bolha;
  if (!bolha) return { ...SEM_BOLHA, janela_com_tema };

  const texto = bolha.texto ?? null;
  const imagem = bolha.imagem_url ?? null;
  const corDaBolha = hexOuNulo(bolha.cor);
  // `bolha: {}` é o pedido de tirar o tema: nada a aplicar, nem a cor do chat.
  if (texto === null && imagem === null && corDaBolha === null) return { ...SEM_BOLHA, janela_com_tema };

  const cor = corDaBolha ?? hexOuNulo(config.cor);
  return {
    texto,
    imagem_url: imagem,
    cor,
    // A escolha do tema (`texto_sobre_cor`) vale no lugar do cálculo de contraste.
    cor_texto: cor !== null ? textoSobreCor(cor, tema.texto_sobre_cor) : null,
    janela_com_tema,
  };
}
