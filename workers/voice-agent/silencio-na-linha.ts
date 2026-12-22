/**
 * Silêncio na ligação: quando a pessoa para de responder, a IA pergunta se ela
 * ainda está na linha e, se nada vier, se despede e desliga.
 *
 * Sem isto a ligação muda não tinha fim: o `semantic_vad` só cria resposta
 * quando ouve fala, então a IA esperava até alguém desligar (medido ao vivo em
 * 22/12/2026: a pessoa ficou calada e a IA não disse mais nada). Numa ligação
 * que nós fazemos, a linha esquecida ainda gasta minuto do provedor SIP.
 *
 * Desligado por padrão: quem quer liga em `VOICE_SILENCE_SECONDS`.
 */
const MINIMO_S = 5;
const MAXIMO_S = 120;

/**
 * Segundos de silêncio até cada passo, em ms. Vazio, fora de 5 a 120 ou com a
 * grafia errada = desligado (`null`): um valor ruim não pode cortar ligação.
 */
export function limiteDeSilencioMs(valor: string | undefined): number | null {
  const texto = valor?.trim() ?? "";
  if (!/^\d+$/.test(texto)) return null;
  const segundos = Number(texto);
  return segundos >= MINIMO_S && segundos <= MAXIMO_S ? segundos * 1000 : null;
}

export const AVISO_PERGUNTAR = `A pessoa está em silêncio na ligação. Numa frase
curta, no idioma da conversa, pergunte se ela ainda está na linha. Se você ainda
não se apresentou, apresente-se antes. Não encerre a ligação agora.`;

export const AVISO_DESPEDIR = `A pessoa continua em silêncio. Numa frase curta, no
idioma da conversa, diga que não está ouvindo ninguém e que vai desligar, e
despeça-se. Não faça nenhuma pergunta.`;

export type PassoDoSilencio = "perguntar" | "despedir" | "desligar";
const PASSOS: readonly PassoDoSilencio[] = ["perguntar", "despedir", "desligar"];

/**
 * Conta só o silêncio de verdade: o relógio zera enquanto a IA fala ou pensa e
 * enquanto a pessoa fala. O terceiro passo existe para quando a despedida não
 * sai (a API recusou a resposta, por exemplo): a linha não pode ficar presa.
 */
export class VigiaDoSilencio {
  private desde: number;
  private passo = 0;

  constructor(
    private readonly limiteMs: number,
    private readonly agora: () => number = Date.now,
  ) {
    this.desde = agora();
  }

  /** Há som ou trabalho na ligação: o relógio recomeça, sem voltar o passo. */
  ocupada(): void {
    this.desde = this.agora();
  }

  /** A pessoa voltou a falar: tudo recomeça do primeiro passo. */
  pessoaFalou(): void {
    this.passo = 0;
    this.desde = this.agora();
  }

  /** Chamado com a linha quieta. Devolve o passo que venceu agora, uma vez só. */
  linhaQuieta(): PassoDoSilencio | null {
    if (this.agora() - this.desde < this.limiteMs) return null;
    const vencido = PASSOS[Math.min(this.passo, PASSOS.length - 1)]!;
    this.passo += 1;
    this.desde = this.agora();
    return vencido;
  }
}
