---
impacto: nada_mudou
secao: corrigido
titulo: O X dos avisos no celular ganha área de toque de 44 px sem crescer o desenho
---

No celular, o botão de fechar dos avisos (sonner) continuava com 20×20 porque a regra do `globals.css` perdia de especificidade para a folha da biblioteca. Agora o X e o botão de ação ampliam só a área que recebe o toque com `::after`, mantendo o tamanho visível; o corte segue em `largura < 64rem`. Crédito: @hudson-souza-mkt.

Refs #7073.
