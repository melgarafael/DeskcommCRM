---
impacto: nada_mudou
secao: corrigido
titulo: O número de voz se cadastra com o trunk SIP salvo pela organização
---

Em Conexões › Telefonia, cadastrar um número (DID) respondia "Troncal de voz não configurado no servidor." em toda instalação que não tinha a variável `VOIP_TRUNK_ENDPOINT` no `.env` — que é o estado de fábrica —, mesmo com o trunk já salvo em Configurações › Trunk SIP. A ligação de saída já usava o trunk da tela; o cadastro do número, não.

Agora o cadastro do número usa a mesma regra da ligação: o trunk ativo salvo pela organização e, só sem ele, o `VOIP_TRUNK_ENDPOINT` da instalação. Sem nenhum dos dois, a mensagem diz o que fazer: "Nenhum trunk SIP ativo nesta organização. Cadastre-o em Configurações › Trunk SIP." O diálogo de novo número deixou de afirmar que o trunk "já está configurado pela plataforma".
