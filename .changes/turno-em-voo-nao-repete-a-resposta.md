---
impacto: nada_mudou
secao: corrigido
titulo: A IA não repete a resposta quando o cliente escreve com o turno em andamento
---

Quando o cliente manda uma mensagem nova enquanto a IA ainda está montando a resposta do turno anterior, o turno em voo confere de novo, imediatamente antes da primeira bolha, se chegou alguma mensagem nova depois do trecho que ele leu. Se chegou, a resposta que ainda não saiu é descartada (sem enviar nem parte dela), o motivo fica registrado no job e o turno aberto pela mensagem nova lê a conversa inteira e responde a tudo. O cliente deixa de receber a resposta repetida quando escreve antes de ela começar a sair (depois da 1ª bolha a resposta segue inteira); nada muda na janela de agrupamento de mensagens.
