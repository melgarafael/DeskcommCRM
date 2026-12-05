---
impacto: nada_mudou
secao: corrigido
titulo: A importação de histórico deixa de duplicar as mensagens de contatos que o WhatsApp identifica por @lid
---

Quando o WhatsApp entrega o chat como `@lid`, o caminho ao vivo grava a mensagem com esse identificador (`false_<lid>@lid_<mensagem>`), enquanto o acervo do mesmo contato pode trazer a MESMA mensagem com o telefone (`false_<telefone>@c.us_<mensagem>`). A importação consultava apenas as variantes de telefone, não reconhecia a linha já gravada e inseria a duplicata. Agora ela lê o lid do contato e dos telefones extras uma vez por página e inclui a forma `@lid` entre os candidatos de `external_id`, mantendo as formas atuais e o bare que o envio grava. Contato sem lid continua com exatamente a lista de antes, e nada muda para quem não usa a importação de histórico. Não há migration nem ação necessária na atualização.

Contribuição de @webtecnica, a partir da issue #5574.
