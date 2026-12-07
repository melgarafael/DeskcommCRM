---
impacto: nada_mudou
secao: corrigido
titulo: Varredura de saúde dos canais passa a cobrir todas as sessões
---

A varredura de saúde dos canais agora dá a vez a todas as sessões não arquivadas, em vez de sondar as mesmas cinquenta a cada rodada. A vez mora numa coluna própria, carimbada a cada tentativa de sonda — então a conexão que não responde também sai da frente, em vez de segurar a fila para sempre. A tela de Conexões continua mostrando a última verificação bem-sucedida, que não é mais confundida com uma tentativa sem resposta. Nenhuma organização leva o lote inteiro: quando há outra empresa na fila, sobra pelo menos um lugar para ela, e a conexão de outra organização com o transporte caído deixa de passar rodadas sem ser perguntada. Sessões de chamada de voz e resíduos de teste não ocupam mais lugar no lote.
