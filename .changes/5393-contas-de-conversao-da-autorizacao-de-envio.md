---
impacto: nada_mudou
secao: corrigido
titulo: Conversões Google sugerem a conta da autorização de envio, e avisam quando a conta da regra não é confirmada
---

Em Configurações › Conversões, a lista de contas de uma regra do Google vinha da autorização de **relatórios**, enquanto o envio usa a autorização de **conversões**. Dava para escolher uma conta que o envio nunca alcança, e o erro só aparecia no primeiro envio, longe da tela. Agora a lista mostra a conta da conexão de envio.

Ao salvar uma regra ligada cuja conta não é a da conexão nem foi informada sob o MCC dela, a regra é gravada e a tela avisa, com o número da conta, para conferir o acesso. Não é recusa: o acesso direto de quem autorizou também chega a outras contas, e só o Google sabe quais. Se a autorização de envio está conectada, mas a conexão ainda não tem conta padrão, a regra também é gravada, com aviso. Cada conta avisada fica registrada na auditoria da gravação. A recusa fica para um caso só: sem autorização de envio conectada, uma regra ligada com conta de destino não é salva, porque nenhuma conta seria alcançada; a tela pede para conectar o Google acima ou pausar essa regra.

Contribuição de @webtecnica (#5393).
