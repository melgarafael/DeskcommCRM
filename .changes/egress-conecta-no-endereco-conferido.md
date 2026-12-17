---
impacto: nada_mudou
secao: corrigido
titulo: Webhooks de saída e servidores MCP externos conectam no endereço que foi conferido
---

Antes de enviar um webhook de saída ou de chamar um servidor MCP externo, o sistema confere se o endereço de destino é permitido. A partir desta versão, a conexão é feita exatamente no endereço que passou nessa conferência. O endereço cadastrado, o conteúdo enviado, a assinatura, as tentativas e o prazo continuam os mesmos.

Nenhuma ação necessária na VPS.
