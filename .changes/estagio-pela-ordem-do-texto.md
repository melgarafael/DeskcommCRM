---
impacto: nada_mudou
secao: corrigido
titulo: A sugestão de etapa da IA não troca mais "perdido" por "ganho" quando o modelo explica a resposta
---

Antes de cada resposta, a IA sugere ao agente em que etapa do funil a conversa está. Quando o modelo respondia com mais de uma etapa no texto, por exemplo "lost, not won", valia a etapa que vinha primeiro na lista do funil, e a dica dizia "ganho" para uma conversa perdida. Agora vale a primeira etapa que aparece na resposta, e uma etapa negada logo antes ("not won") é ignorada. Quando o modelo responde só com a etapa, nada muda. Contribuição de @davidcelekli.
