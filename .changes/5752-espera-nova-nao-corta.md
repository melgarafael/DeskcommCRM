---
impacto: nada_mudou
secao: corrigido
titulo: A espera nova não é mais cortada por uma resposta que chegou antes de ela começar
---

O fluxo "vai pensar" mandava duas mensagens em menos de um minuto quando o lead respondia duas vezes seguidas: a segunda mensagem entrava entre a classificação e o primeiro passo da espera longa e o motor entendia que a espera já tinha sido respondida, seguindo na hora. Agora um `wait` só aceita ser cortado por resposta depois de estacionar de fato (o registro de início da espera). Na primeira passada, a mensagem que chega antes disso só é segurada quando é continuação da conversa que acabou de ser classificada — a classificação é o passo anterior na trilha da inscrição —, e aí a espera roda o tempo configurado. A resposta ao envio que veio antes da espera continua cortando o timer, como sempre cortou, e quem responde durante a espera segue com a próxima mensagem na hora.
