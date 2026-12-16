---
impacto: nada_mudou
secao: corrigido
titulo: Guia de instalação passa o idioma ao servidor único, e o assunto em inglês ganha teste
---

O guia de instalação para agentes (`deskcomm-instalar`) dizia que o instalador de servidor único pede "só o domínio" e que, com `--domain`, não faz nenhuma pergunta. Desde o #6352 ele também pede o idioma do sistema: agora o guia manda o agente passar `APP_LOCALE` (`pt-BR`, `es` ou `en`) junto com o domínio, porque numa execução sem terminal a pergunta fica sem resposta e a instalação nasce em português. O teste de shell dos modelos do GoTrue passa a cobrir a troca do assunto em português, gravado por versões antigas do kit, pelo assunto em inglês numa instalação com `APP_LOCALE=en`. Nenhuma ação para quem opera a VPS.

Complemento da contribuição de @webtecnica (#6352), a partir da issue #6284.
