---
impacto: nada_mudou
secao: corrigido
titulo: O fechamento do faturamento conta a venda do fim da noite no dia da empresa
---
Uma venda finalizada às 23:30 em São Paulo não muda mais de mês no relatório de Faturamento: o dia da venda passou a ser o dia civil no fuso da organização, e não o do servidor. Antes, numa instalação com o banco em UTC, essa venda entrava no dia 1º e o fechamento do mês perdia o último dia de movimento. As datas do período continuam sendo as que a tela pede, e nada do que já foi gravado é reescrito.
