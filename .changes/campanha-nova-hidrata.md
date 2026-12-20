---
impacto: nada_mudou
secao: corrigido
titulo: Nova campanha deixa de disparar o erro de hidratação do React (#418) ao abrir
---

Abrir **Campanhas › Nova campanha** não dispara mais, em parte das cargas, o `Minified React error #418` (falha de hidratação). A lista de números do "Enviar pelo número" só entra na tela depois de hidratar: quando ela chegava antes, as opções nasciam num render comparado com o HTML do servidor, que ainda não as tinha. Nada muda no que a tela mostra — os números aparecem como antes, logo em seguida.
