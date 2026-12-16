---
impacto: nada_mudou
secao: corrigido
titulo: No cadastro com aprovação, a empresa aprovada fica atribuída a quem a indicou
---

Com **Cadastro com aprovação** ligado em `/admin/cadastro`, quem se cadastrava pelo
link de indicação (`/signup?indica=CODIGO`) perdia o código quando o administrador
aprovava o pedido: a empresa nascia sem a indicação, nada aparecia em
**Cobrança › Indicações** e a comissão de quem indicou não era registrada.

Agora a aprovação leva o código do link até a empresa nova, do mesmo jeito que o
cadastro aberto já fazia. Pelo mesmo motivo, o **idioma e o fuso** escolhidos no
cadastro também chegam à empresa aprovada; antes ela nascia sempre em português
do Brasil.

Pedidos aprovados antes desta versão não são corrigidos sozinhos. No modo
**apenas por convite** o link de indicação não abre cadastro: só entra quem tem
convite, e o convidado entra numa empresa que já existe, então não há empresa
nova para atribuir.
