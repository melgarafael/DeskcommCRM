---
impacto: nada_mudou
secao: corrigido
titulo: O radar de risco deixa de repetir o esfriamento dos mesmos negócios a cada rodada
---

Quando a organização passava de mil estados de risco gravados, o radar lia só os primeiros mil e tratava os negócios de fora como novos: o aviso de "esfriou" era regravado a cada rodada de 15 minutos, enchendo a linha do tempo e gastando banco e tráfego à toa. Agora o radar lê, em lotes, o estado gravado de cada negócio aberto que avalia, e, se não conseguir provar que leu tudo, para e registra o erro em vez de comparar contra uma lista cortada. Os estados de negócios já fechados não entram mais nessa leitura.

Contribuição de @Alyandher (#6329).
