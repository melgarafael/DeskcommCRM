---
impacto: capacidade_nova
secao: adicionado
titulo: Motivo de encerramento da conversa
---

Em **Configurações › Atendimento** há agora o cartão **Motivos de encerramento**: quem administra cadastra os motivos (por exemplo "Venda concluída", "Sem retorno"), ativa, desativa e reordena. Com pelo menos um motivo ativo, o diálogo de encerrar a conversa pede o motivo, e o botão só confirma depois da escolha. O motivo fica gravado por atendimento: a conversa reaberta e fechada de novo recebe um motivo novo, sem apagar o anterior.

Sem nenhum motivo ativo, nada muda: encerrar continua como sempre foi. Só a pessoa que encerra pela tela é obrigada a escolher; token de API e automações podem informar `close_reason_id` em `POST /api/v1/conversations/{id}/close`, mas não são cobrados. Um motivo que já foi usado não pode ser apagado, apenas desativado.
