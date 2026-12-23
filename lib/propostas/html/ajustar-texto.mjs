// Código fixo do renderizador, nunca vindo do HTML. O navegador continua com
// JavaScript da página desativado. Campos marcados podem reduzir a fonte para
// caber no espaço que o designer reservou, sem cortar o nome ou o valor.
export const AJUSTAR_TEXTO = `(async () => {
  await document.fonts.ready;
  for (const elemento of Array.from(document.querySelectorAll('[data-fit-text="true"]')).slice(0, 100)) {
    if (!(elemento instanceof HTMLElement) || elemento.clientWidth <= 0) continue;
    let tamanho = parseFloat(getComputedStyle(elemento).fontSize);
    const intervalo = document.createRange();
    intervalo.selectNodeContents(elemento);
    const transborda = () => {
      if (elemento.scrollWidth > elemento.clientWidth || elemento.scrollHeight > elemento.clientHeight) return true;
      // Em uma caixa flex com overflow oculto, scrollHeight/scrollWidth podem
      // ignorar a parte do texto que saiu pelo lado de cima ou da esquerda.
      const caixa = elemento.getBoundingClientRect();
      const texto = intervalo.getBoundingClientRect();
      return texto.top < caixa.top - 0.5 || texto.bottom > caixa.bottom + 0.5 ||
        texto.left < caixa.left - 0.5 || texto.right > caixa.right + 0.5;
    };
    for (let tentativa = 0; tentativa < 24 && transborda(); tentativa++) {
      tamanho *= 0.93;
      elemento.style.fontSize = tamanho + 'px';
    }
  }
})()`;
