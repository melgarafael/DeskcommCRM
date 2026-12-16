---
impacto: nada_mudou
secao: corrigido
titulo: O formulário de Meta de vendas aparece todo em inglês
---

Com a interface em English, o formulário em Configurações › Meta de vendas saía quase todo em
português — «Indicador», «Quantidade de vendas ganhas», «Valor vendido», «De quem é a meta»,
«Empresa (todos)», «Valor no mês» e os avisos de leitura e de erro — porque doze frases da tela
não tinham entrada em `lib/i18n/traducoes/en.json`. Agora elas têm, e o formulário fica em
inglês de ponta a ponta. Nada muda para quem usa o sistema em português.

Contribuição de @soubhagya-behera, a partir da issue #6203.
