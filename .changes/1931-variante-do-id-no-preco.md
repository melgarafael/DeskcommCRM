---
impacto: nada_mudou
secao: corrigido
titulo: O modelo pedido ao roteador com variante volta a ter custo e a entrar no teto
---

Chamadas com o id que o roteador publica com variante (`:beta`) deixam de ficar sem custo. O preço é o do modelo, e a tela de Uso e o teto de gasto passam a contar essas chamadas. Ids com a versão grafada com ponto já eram reconhecidos.

A variante gratuita (`:free`) continua sem herdar o preço do modelo pago, e modelo sem preço conhecido continua avisando em vez de contar como chamada de graça.
