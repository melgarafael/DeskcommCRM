---
impacto: nada_mudou
secao: corrigido
titulo: A espera nova não é mais cortada por uma resposta que chegou antes de ela começar
---

O fluxo "vai pensar" mandava duas mensagens em menos de um minuto quando o lead respondia duas vezes seguidas: a segunda mensagem entrava entre a classificação e o primeiro passo da espera longa e o motor entendia que a espera já tinha sido respondida, seguindo na hora. Agora um `wait` só aceita ser cortado por resposta depois de estacionar de fato (o registro de início da espera); a mensagem que chega antes disso é tratada como parte da conversa que ainda estava sendo classificada, e a espera roda o tempo configurado. O comportamento de quem responde durante a espera continua o mesmo: a próxima mensagem sai na hora.
