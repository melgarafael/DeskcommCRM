/**
 * A mensagem é SÓ um código Pix copia e cola? (#6441)
 *
 * O cliente copia a mensagem inteira e cola no aplicativo do banco. Qualquer
 * coisa a mais na mensagem — o nome do atendente na primeira linha, uma
 * saudação — vai junto e o banco recusa. Quem envia precisa saber reconhecer
 * esse texto para não mexer nele.
 *
 * A regra é a do Manual de Padrões para Iniciação do Pix, do Banco Central:
 * começa por `000201`, termina em `6304` + quatro dígitos hexadecimais, e esses
 * quatro dígitos são o CRC16 (polinômio 0x1021, valor inicial 0xFFFF) de tudo o
 * que vem antes deles. É o CRC que torna o falso positivo improvável: frase
 * comum que comece por `000201` não confere.
 *
 * Espaço e quebra de linha EM VOLTA não contam (quem cola costuma trazer um
 * Enter); no meio, sim — aí a mensagem já não é só o código.
 */

// ponytail: o padrão do código limita a 512 caracteres; o dobro dá folga e
// impede que um texto enorme seja percorrido byte a byte.
const TAMANHO_MAXIMO = 1024;

const FORMA = /^000201[^\r\n]*6304[0-9A-Fa-f]{4}$/;

export function ehCodigoPix(texto: string): boolean {
  const codigo = texto.trim();
  if (codigo.length > TAMANHO_MAXIMO || !FORMA.test(codigo)) return false;
  return crc16(codigo.slice(0, -4)) === codigo.slice(-4).toUpperCase();
}

export function crc16(texto: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(texto)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
