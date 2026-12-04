---
impacto: nada_mudou
secao: corrigido
titulo: Equipe › Atendimento mostra as opções do modo de roteamento no idioma da tela
---

Em Equipe › Atendimento, o seletor "Modo de roteamento" montava as opções a partir de uma lista em
português e não as passava pelo dicionário. Com a tela em espanhol, "Manual (atendente puxa da
fila)" continuava em português — e as outras duas opções também.

Agora as três seguem o idioma da tela pelo dicionário, que já tinha as frases: em espanhol o seletor
mostra "Manual (el asesor toma de la cola)", "Rotación (distribución automática)" e "Menor carga
(quien tiene menos conversaciones)". Em português nada muda.

Nada muda em quem já opera uma instalação: é só o texto da tela.

Contribuição de @yunshu0909, a partir da issue #5625.