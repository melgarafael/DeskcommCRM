---
impacto: capacidade_nova
secao: corrigido
titulo: Duas instalações na mesma VPS atrás do mesmo Traefik deixam de derrubar uma à outra
---

As rotas do Traefik tinham nome fixo (`deskcomm`, `deskcomm-http`, `deskcomm-waha-block`, `deskcomm-supabase` e a do aviso de manutenção). Com duas instalações na mesma VPS, por exemplo uma por cliente atrás do Traefik da Hostinger, as duas declaravam as mesmas rotas, o Traefik acusava "defined multiple times" e os dois domínios respondiam 404.

Agora o nome das rotas sai do nome do projeto de cada instalação (o nome da pasta, ou `COMPOSE_PROJECT_NAME`). Quem quiser escolher o nome pode pôr `TRAEFIK_ROTA` no `.env`. Instalação única não precisa fazer nada: a próxima atualização recria o app com os rótulos novos.
