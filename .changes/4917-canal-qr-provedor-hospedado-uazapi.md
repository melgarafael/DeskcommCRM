---
impacto: capacidade_nova
secao: adicionado
titulo: Canal por QR Code em provedor hospedado (uazapi)
---

O contrato de adaptador de canal ganhou mais um provedor de WhatsApp por QR Code: o `uazapi`, cuja instância roda fora da VPS. A sessão passa a ser identificada por `uazapi_instance_id` e o provedor é escolhido pelo campo `provider` da sessão, como os demais canais.

Nesta primeira fatia o adaptador cobre conexão por QR Code ou código de pareamento, envio de texto, recebimento de mensagem por webhook assinado (HMAC-SHA256) e estado da conexão. A conversa continua no canal `whatsapp`, então contato e histórico existentes seguem os mesmos. O WAHA e as demais conexões não mudaram de comportamento.

Ficam para as próximas fatias da issue #4917: credencial cifrada por organização ou da instalação, proxy gerenciado por cidade, mídia, grupos, edição/reação, status e a migração de um número local para o provedor hospedado.
