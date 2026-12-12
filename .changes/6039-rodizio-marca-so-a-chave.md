---
impacto: nada_mudou
secao: corrigido
titulo: A devolução ao rodízio não apaga mais o que outra parte do sistema gravou na conversa
---
Com o prazo de devolução ligado (`unanswered_return_minutes`), o cron marcava a conversa regravando todos os dados auxiliares dela a partir de uma cópia lida no começo da varredura. O que outra parte do sistema gravou depois daquela leitura (o andamento do menu, a origem do setor, o modo "IA com dono") era apagado, e o que a anonimização do contato tinha apagado voltava. Agora ele grava só a marca dele, no mesmo passo que solta a conversa, e respeita o modo "IA com dono" ligado no meio da varredura. Nada muda para quem não ligou o prazo. Crédito: @angelusbr.
