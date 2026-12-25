---
impacto: nada_mudou
secao: adicionado
titulo: Canal por QR Code em provedor hospedado (uazapi) — fundação
---

Só a fundação do canal por QR Code em provedor hospedado (`uazapi`, issue #4917): nesta fatia não há tela nem rota de conexão, então nada muda para quem usa o produto hoje. O módulo é opcional da instalação e fica desligado de fábrica (`UAZAPI_ENABLED` vazio/qualquer valor diferente de `true`): sem ele o webhook recusa a entrega e nada é enviado.

O contrato de adaptador de canal ganhou o provedor de WhatsApp por QR Code cuja instância roda fora da VPS — o alcance de `capabilities`, a sessão identificada por `uazapi_instance_id` e a ingestão por telefone. A credencial é de cada organização, cifrada na sessão (como no Datafy e no SMS), e uma credencial atende uma única sessão. O webhook usa a prova de origem que o provedor de fato envia (o token da instância repetido no corpo do envelope), e o corpo arquivado é redigido antes de ser guardado para não reter credencial.

Privacidade: os dados da conversa passam por servidor de terceiro — a instância do WhatsApp roda no provedor hospedado, fora da VPS.

Ficam para as próximas fatias da issue #4917: a tela de conexão por QR Code, credencial cifrada por organização na interface, proxy gerenciado por cidade, mídia, grupos, edição/reação, status e a migração de um número local para o provedor hospedado.
