---
impacto: nada_mudou
secao: adicionado
titulo: Assistente que opera o CRM pelo MCP sobe o próprio arquivo para a conversa
---

O MCP ganha a ferramenta `crm_upload_conversation_media`: ela recebe a conversa, o nome do arquivo, o tipo (PDF, PNG ou JPG) e o conteúdo em base64, guarda o arquivo no mesmo lugar do upload do CRM e devolve o `storage_path` que o envio de mídia já aceita. Assim a assistente manda um documento que ela mesma gerou sem precisar de link público — o arquivo deixa de ir para a internet. O limite do MCP é de 10 MB por arquivo (a rota multipart continua aceitando até 50 MB) e o nome e o conteúdo do arquivo não entram no log de auditoria. Nenhuma ação necessária na VPS.

Contribuição de @webtecnica (#5866).
