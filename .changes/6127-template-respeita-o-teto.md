---
impacto: nada_mudou
secao: corrigido
titulo: O envio por template respeita o teto de respostas por conversa
---

A ferramenta de template do agente (`send_template`) agora passa pelo mesmo teto de respostas automáticas por conversa que o `send_message`. Com o teto atingido, o template não sai, o modelo recebe a recusa com o motivo (`teto_de_respostas`) sem derrubar o turno, a equipe é avisada na Central e a conversa é pausada, como já acontecia no envio de texto. Sem o teto atingido, o template continua sendo enviado normalmente.
