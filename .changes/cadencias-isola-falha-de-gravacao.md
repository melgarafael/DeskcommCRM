---
impacto: nada_mudou
secao: corrigido
titulo: Uma falha ao registrar tentativa de cadência não interrompe os demais contatos da rodada
---

Quando a leitura de uma inscrição falhava e o banco também recusava o registro dessa falha, as outras inscrições já reservadas ficavam esperando até a expiração da trava. Agora a rodada continua processando as demais inscrições e mantém a falha sinalizada ao final, sem antecipar a recuperação da inscrição cujo resultado não pôde ser gravado.
