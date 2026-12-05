---
impacto: capacidade_nova
secao: adicionado
titulo: O chat no site pode ser desmontado em site de página única e tem atributos fixos
---

Em site de página única, navegar de uma página pública (onde o chat aparece) para uma área logada deixava a bolha na tela, com os listeners do widget e o auto-abrir ainda ativos. O script passa a expor `window.__webchat.remover()`, que tira a bolha e o iframe do DOM, remove os listeners de `window` e de `document` que ele instalou, cancela o auto-abrir agendado e zera `window.__webchatMontado`; chamar duas vezes não lança, e o script pode montar de novo depois. O iframe e a bolha também ganham `data-webchat="iframe"` e `data-webchat="bolha"`, para esconder por CSS sem depender de `title`/`aria-label` — que continuam como estavam. Pedido da issue #5543.
