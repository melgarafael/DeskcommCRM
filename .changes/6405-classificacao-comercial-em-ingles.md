---
impacto: nada_mudou
secao: corrigido
titulo: Classificação comercial da ficha do negócio aparece em inglês
---

Com o idioma em English, o bloco **Classificação comercial** da ficha do negócio continuava inteiro em português: título, estado («Comercial» e «Não comercial»), motivo, avisos da anonimização e do que acontece ao restaurar, campo de motivo e os botões de confirmar, restaurar e classificar. As 14 frases que o componente já pedia por `t("…")` não tinham entrada em `lib/i18n/traducoes/en.json`; com a chave ausente, o catálogo caía no português de propósito. Agora elas têm tradução em inglês, e o bloco acompanha o idioma escolhido sem mudar o componente nem os textos em português.
