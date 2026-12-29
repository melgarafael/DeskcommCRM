---
impacto: capacidade_nova
secao: adicionado
titulo: O formulário do seu site pode criar a conta em teste grátis, sem cartão
---
`POST /api/v1/tenants/provision` aceita `access_email: true`: a empresa nasce em teste no plano padrão e a pessoa recebe um e-mail para criar a senha e entrar, em vez de a resposta trazer uma chave de API. O pedido também pode dizer idioma, fuso e país da empresa e o IP de quem preencheu, que limita a 5 pedidos por hora. O mesmo identificador nunca cria duas empresas. A porta continua desligada até você definir `TENANT_PROVISIONING_SECRET` no `.env`; o passo a passo está em `docs/saas/teste-pelo-site.md`. Quem já usa a rota sem esse campo não muda nada. Crédito: @jmpo.
