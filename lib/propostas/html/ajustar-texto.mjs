// Código fixo do renderizador, nunca vindo do HTML. O navegador continua com
// JavaScript da página desativado. Campos marcados podem reduzir a fonte para
// caber no espaço que o designer reservou, sem cortar o nome ou o valor.
export const AJUSTAR_TEXTO = `(async () => {
  await document.fonts.ready;
  for (const elemento of Array.from(document.querySelectorAll('[data-fit-text="true"]')).slice(0, 100)) {
    if (!(elemento instanceof HTMLElement) || elemento.clientWidth <= 0) continue;
    let tamanho = parseFloat(getComputedStyle(elemento).fontSize);
    for (let tentativa = 0; tentativa < 24 && elemento.scrollWidth > elemento.clientWidth; tentativa++) {
      tamanho *= 0.93;
      elemento.style.fontSize = tamanho + 'px';
    }
  }
})()`;
