---
impacto: capacidade_nova
secao: adicionado
titulo: O formulário do site pode registrar o consentimento do contato
---

Quem capta lead pelo formulário do próprio site pela entrada automática genérica passa a poder registrar que a pessoa autorizou o contato. Na configuração da fonte, o mapa de campos (`field_map`) aceita a lista `consent` com o nome do campo do formulário que traz a resposta — do mesmo jeito que já declara os campos de nome, telefone e e-mail.

Quando esse campo chega afirmativo (`true`, `sim`, `aceito`, `1`, `on`, entre as respostas reconhecidas), o contato recebe o consentimento de marketing com a data e a origem do envio, tanto ao nascer quanto ao ser reaproveitado por um envio seguinte. Resposta negada, campo ausente ou fonte sem `field_map.consent` não afirmam nada: o consentimento do contato fica como estava.
