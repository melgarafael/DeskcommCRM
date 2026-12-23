---
impacto: nada_mudou
secao: corrigido
titulo: Uma falha ao consultar avisos anteriores não repete disparos por data
---

Se a consulta ao histórico falhar, as automações de aniversário e de data do funil tentam consultar mais uma vez antes de enviar. Se as duas tentativas falharem, só o lote afetado fica sem aviso naquela rodada, para evitar uma mensagem ou cobrança em duplicidade.
