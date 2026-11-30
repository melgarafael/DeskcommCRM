---
impacto: capacidade_nova
secao: corrigido
titulo: A campanha explica o modo de teste do número e diz onde liberar
---

Com o número em modo de teste, cada destinatário fora da lista de teste falhava com "Envio automático bloqueado pelo modo de teste do canal." e a tela não dizia de quem era o modo nem onde mudar. Agora a falha diz que o modo de teste é do número da campanha, que só a lista de teste recebe, e o caminho para liberar (Conexões › o número › "Configurar acesso da IA"), com um link para Conexões. Antes de "Iniciar envio" e dentro de "Enviar teste", a tela avisa quantos destinatários vão falhar. A trava não muda: campanha continua respeitando o modo de teste.

Para quem integra pela API, dois campos novos, só acrescentados (nada some nem muda de nome):

- `GET /api/v1/campaigns/:id/recipients`: cada destinatário traz `codigo_da_falha` ao lado de `motivo_da_falha`. É `null` quando o destinatário não falhou; numa falha pelo modo de teste do número, vale `pre_go_live`. Outros códigos podem aparecer, e valores novos podem surgir em versões futuras. `motivo_da_falha` segue com a mesma frase de antes.
- `GET /api/v1/campaigns/:id`: a campanha traz `modo_de_teste`. Numa campanha pronta para iniciar (`ready`) cujo número está em modo de teste, ele é `{ "vao_falhar": N }`, com quantos destinatários da fila a trava vai recusar. Nos outros casos, `null`.

Conserto de @webtecnica.
