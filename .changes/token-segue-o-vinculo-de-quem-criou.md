---
impacto: exige_acao
secao: alterado
titulo: O token de API acompanha o acesso de quem o criou
---

O token de API vale enquanto a pessoa que o criou faz parte da empresa, e com o
papel que ela tem hoje. Os tokens da instalação, os de quem administra a
plataforma e os das integrações valem por si.

## Requer atenção

Se uma integração sua responder 401 depois da atualização, o token dela foi
criado por alguém que não faz mais parte da empresa. Em Configurações, Tokens de
API, gere um token novo com uma pessoa ativa e troque-o na integração.

Se responder 403, o papel de quem criou o token não alcança a operação: gere
outro com uma pessoa que tenha esse papel. Integração que segue respondendo não
precisa de nada.
