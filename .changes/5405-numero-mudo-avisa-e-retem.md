---
impacto: capacidade_nova
secao: alterado
titulo: Número que parece conectado mas não entrega abre um aviso na Central e segura os agendamentos
---

Uma conexão pode aparecer como ativa e mesmo assim deixar de entregar: as mensagens saem do CRM e nunca chegam ao servidor de mensagens. Agora, quando um número junta envios sem nenhuma confirmação depois do prazo, a Central abre um aviso para esse número, no idioma da organização, e as mensagens agendadas dele ficam retidas em vez de virarem mais envios perdidos. Nada é cancelado: quando o número volta a entregar, os agendamentos seguem.

A régua conta só envios sem confirmação nenhuma. Envio que chegou ao servidor, foi entregue ou lido não conta, e a entrega mais nova encerra o episódio e fecha o aviso sozinha. A leitura olha no máximo as últimas 6 horas e só vale em conexão cujo canal confirma a entrega mensagem por mensagem; nas outras, o aviso não abre. Para isso, a confirmação de que a mensagem chegou ao servidor passa a ser gravada em toda mensagem enviada.

Contribuição de @webtecnica (#5405), a partir da issue #5358.
