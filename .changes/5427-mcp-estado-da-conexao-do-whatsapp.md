---
impacto: capacidade_nova
secao: adicionado
titulo: MCP › nova ferramenta de leitura diz se cada canal de conversa está conectado
---

Até aqui, só a tela e o vigia interno da instalação sabiam que um número de
WhatsApp tinha caído. Um monitor de fora, conectado por token de API, não tinha
como perguntar, e a queda aparecia quando o cliente reclamava.

A nova ferramenta `crm_get_channel_status` devolve, para cada canal de conversa
da organização (os números de WhatsApp e os demais canais de mensagem), o estado da conexão (por exemplo `WORKING`, `STOPPED`, `FAILED` ou
`SCAN_QR_CODE`), o motivo quando caiu, quando o estado mudou e quando a conexão
foi conferida pela última vez. Ela pede o escopo `mcp:read` e o papel `agent` (a tela de canais aceita
qualquer membro; a ferramenta é mais restrita), e não mostra os canais
arquivados nem a linha de chamada de voz, cujo estado não é vigiado.

Ela não devolve telefone, nome interno da sessão, QR, credencial nem conversa.
Nada muda para quem não usa o MCP.

Contribuição de @diogoamorim2.
