---
impacto: nada_mudou
secao: corrigido
titulo: Os filtros "Ações" e "Ator (ID do usuário)" da auditoria da plataforma agora acompanham o idioma da tela
---

Em Painel da plataforma → Auditoria, o multi-select de ações ("Actions") e o campo de ator ("Actor (user ID)") apareciam em inglês mesmo com o sistema em português ou espanhol. Os dois textos passaram a usar o dicionário de idiomas, exibindo "Ações" e "Ator (ID do usuário)" em português, "Acciones" e "Actor (ID de usuario)" em espanhol, e "Actions" e "Actor (user ID)" em inglês. O comportamento do filtro não mudou: os mesmos valores continuam indo para `actions` e `actor_user_id`.

Contribuição de @webtecnica, com o trabalho anterior de @NginxL no #5657, a partir da issue #5640.
