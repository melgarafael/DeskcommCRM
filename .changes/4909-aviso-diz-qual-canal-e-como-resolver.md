---
impacto: nada_mudou
secao: corrigido
titulo: O aviso de canal em modo de teste diz qual canal é e como resolver
---

Um canal em modo de teste sem testador autorizado vira aviso na Central — mas o aviso dizia só "este canal" e mandava "autorizar os números de teste ou abrir o canal ao público". Numa empresa com dois canais, quem lia pensava no WhatsApp principal, que respondia normalmente, e concluía que o aviso era falso; e num canal sem nenhum agente publicado, autorizar testador ou abrir ao público não faz a IA responder, porque não há quem responda.

O título e o corpo agora nomeiam a conexão pelo nome dado em Conexões (`display_name`, com o número como reserva e a frase antiga quando os dois estão vazios). E a última frase do corpo passou a ser a saída do bloqueio de verdade: sem agente publicado, o aviso manda ligar um agente ao canal e publicar a versão; com o agente pausado, retomá-lo; com o roteador desligado, ligá-lo. "Autorize os números de teste ou abra o canal ao público" continua sendo a saída — mas só onde ela resolve, que é o canal com agente no ar. A regra de quando o aviso aparece não mudou: mesma régua de dias, mesmo gate, mesmas listas, e o canal com agente no ar recebe o texto de antes, byte a byte.
