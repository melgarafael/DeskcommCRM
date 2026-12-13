---
impacto: nada_mudou
secao: corrigido
titulo: Rejeitar a sugestão e pedir outra gera uma sugestão nova, que usa o feedback
---

No modo assistido, **Rejeitar** a sugestão (com ou sem texto em «Feedback para a próxima sugestão») e clicar de novo em «Sugerir resposta» devolvia o mesmo rascunho, já recusado, e a tela ficava vazia sem dizer por quê. A regra do recurso continua sendo uma sugestão por contexto: o que mudou é que a recusada deixa de ocupar a vaga.

Agora a nova sugestão sai na hora, mesmo sem mensagem nova do cliente e sem ninguém assumir a conversa, e o feedback que você escreveu chega ao agente — é ele que orienta a reescrita. Com uma sugestão ainda na tela, «Sugerir resposta» não gasta outra geração nem apaga o texto que você estava editando.

O que impedia o feedback de chegar também foi corrigido: a consulta que colhia os últimos feedbacks da conversa comparava a fronteira de atendimento inteira (com o estado da conversa) com a identidade gravada na sugestão, e nunca encontrava a própria linha.

Contribuição de @webtecnica (#6110), a partir do relato de @altmidias na #6095.
