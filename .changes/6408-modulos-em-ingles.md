---
impacto: nada_mudou
secao: corrigido
titulo: A tela de Módulos aparece toda em inglês
---

Com a interface em English, Configurações › Módulos saía em português — o título, as
explicações e a linha da Hotelaria — porque onze frases da tela não tinham entrada em
`lib/i18n/traducoes/en.json`. Agora elas têm, e a tela fica em inglês de ponta a ponta.
Nada muda para quem usa o sistema em português.

Contribuição de @yztutu, a partir da issue #6408.
