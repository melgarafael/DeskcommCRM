---
impacto: nada_mudou
secao: corrigido
titulo: Foto do grupo de WhatsApp é baixada, e a ficha pede a foto de novo
---

O contato `kind = 'whatsapp_group'` nasce sem `wa_identity`; só tem `source_metadata.group_chat_id`. A varredura do cron de fotos (`app/api/v1/cron/contact-avatars/route.ts`) filtrava por `wa_identity` e nunca visitava o grupo, então a foto do grupo nunca era baixada. Agora a varredura inclui `kind = 'whatsapp_group'`, seleciona `source_metadata` e monta o chatId `…@g.us` a partir de `group_chat_id`, pedindo a foto à sessão da conversa do grupo (a mesma por onde o contato fala). O montador de chatId virou a régua pura `lib/contacts/chat-id-do-contato.ts`.

Na ficha do contato (e do grupo), a foto do WhatsApp ganhou o botão "Atualizar foto do WhatsApp", que põe o contato na varredura seguinte pelo mesmo `DELETE` já existente. A foto atual não some: ela segue na ficha até a varredura trazer a nova, e, se o WhatsApp não devolver foto nenhuma, continua a mesma. Quando a foto é manual (`avatar_source = 'manual'`), o botão não aparece e a tela explica: o cron não sobrescreve imagem enviada pela equipe; remover a imagem volta o contato à foto do WhatsApp.

Refs #6287.
