---
impacto: nada_mudou
secao: corrigido
titulo: Juntar fichas volta a funcionar para contato que já recebeu follow-up
---

Juntar duas fichas dava erro quando a ficha absorvida já tinha passado por um retorno automático, mesmo que ele já tivesse terminado. Nada era juntado. Isso também acontecia com quem teve a conversa devolvida para a IA.

Agora a fusão conclui e leva esse histórico para a ficha que fica. Se havia um retorno ainda por sair, ele não é enviado com os dados da ficha antiga: é descartado, e a Central avisa, como já acontece quando o atendimento muda antes do envio.
