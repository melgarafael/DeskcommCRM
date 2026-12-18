---
impacto: capacidade_nova
secao: corrigido
titulo: A automação passa a enviar pela sessão social quando o contato tem identidade de rede social, sem telefone
---

Uma regra de automação com `message.received` numa sessão de rede social (Instagram/Facebook via Zernio, `provider = zernio_social`) parava em `skipped` com o motivo `no_phone`: o contato que entra pela DM nasce só com `social_identity`, sem telefone, e a guarda compartilhada recusava qualquer envio sem número. Agora as ações que enviam ou respondem pela sessão configurada — `send_whatsapp_message`, `send_ai_message` e `request_satisfaction` — usam a mesma guarda sem telefone já aplicada à resposta privada de comentário quando o contato tem `social_identity` e a sessão é `zernio_social`.

O bloqueio continua o mesmo para contato inexistente, anonimizado, pessoal, bloqueado e para quem recusou o recebimento; e qualquer sessão de WhatsApp (ou de outro provider que não seja a social) continua recusando contato sem telefone com `no_phone`. Regras sem sessão configurada e canais fora da sessão social informada não mudam nesta fatia.
