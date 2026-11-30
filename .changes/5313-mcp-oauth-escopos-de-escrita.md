---
impacto: capacidade_nova
secao: adicionado
titulo: Conexão MCP por OAuth grava a ficha e comanda conversas quando o admin marca "Ler e alterar"
---

Quem conecta Claude.ai, ChatGPT ou outro cliente MCP só por OAuth agora pode receber os escopos
`contacts:write` e `conversations:write` junto com a conexão. Eles entram apenas quando, na tela de
consentimento, a pessoa marca **Ler e alterar** — a mesma opção que já existia, agora com a lista do
que ela libera escrita na ficha do cliente direto, sem passar por proposta, e o comando de pausar,
retomar, encerrar e reabrir o atendimento das conversas. Sem a marcação, a conexão continua só de
leitura e nada muda.

Conexões OAuth já autorizadas mantêm os escopos que receberam: para valer, remova a conexão na tela
API Tokens e conecte de novo. Nenhum outro escopo de escrita foi aberto nesta mudança.
