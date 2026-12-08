---
impacto: capacidade_nova
secao: adicionado
titulo: Quem opera o CRM pelo MCP sobe o próprio arquivo para a conversa
---

O MCP ganha a ferramenta `crm_upload_conversation_media`: ela recebe a conversa, o nome do arquivo, o tipo (PDF, PNG ou JPG) e o conteúdo em base64, guarda o arquivo no mesmo lugar do upload do CRM e devolve o `storage_path` que o envio de mídia já aceita. Assim o assistente manda um documento que ele mesmo gerou sem precisar de link público — o arquivo deixa de ir para a internet. O limite do MCP é de 10 MB por arquivo (a rota multipart continua aceitando até 50 MB); o servidor MCP passa a aceitar corpos de até ~14 MB para comportar esse arquivo em base64, em vez dos 4 MB de antes. O nome e o conteúdo do arquivo não entram no log de auditoria. Nenhuma ação necessária na VPS.

Contribuição de @webtecnica (#5866).
