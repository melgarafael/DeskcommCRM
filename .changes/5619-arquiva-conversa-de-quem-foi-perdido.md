---
impacto: capacidade_nova
secao: adicionado
titulo: Automação arquiva a conversa de quem foi dado como perdido, e ela sai da Fila e de Todas
---

Quem perde um negócio deixa de lotar a Fila: a automação ganhou a ação **Arquivar a conversa do cliente**. Numa regra como “quando o negócio for perdido → arquivar a conversa”, a conversa do contato vai para **Arquivadas** pelo mesmo caminho do botão Arquivar, e some da Fila e da aba Todas. A etapa do negócio **não muda** — arquivar é sobre a conversa, não sobre o funil; quem move o card continua sendo o fluxo ou o atendente. Se o cliente escrever de novo, a conversa volta, e o botão Reabrir continua à mão em Arquivadas. A ação fica registrada na Atividade da automação e deixa o rastro `conversation.archived` no histórico de eventos, com a regra que mandou arquivar. Configuração necessária: nenhuma — a ação nova aparece na paleta de automações depois da atualização. Crédito: @webtecnica.

Para quem escreve **módulo conectado**: `GET /api/v1/conversations` ganhou o parâmetro **opcional** `exclude_archived=true`, que esconde só as arquivadas (fechada continua na lista — é histórico, não descarte). É acréscimo, então o `HOST_API_VERSION` **não** subiu; o instantâneo do contrato foi regenerado.
