---
impacto: nada_mudou
secao: corrigido
titulo: Ligação de saída funciona com o trunk cadastrado na tela
---

Com um trunk SIP cadastrado e ativo em Configurações › Trunk SIP, toda ligação de saída falhava antes de chegar ao provedor: o destino enviado ao Asterisk saía com um nome inválido, sem a tecnologia `PJSIP/`. Agora a ligação sai pelo trunk da tela sem nenhuma configuração extra; quem usa `VOIP_TRUNK_ENDPOINT` no `.env` continua exatamente como estava. Crédito: @tadatrolai.

Closes #6839.
