---
impacto: nada_mudou
secao: alterado
titulo: O WAHA sobe para a versão 2026.10.1, fixada por digest, que corrige o Node2Shell
---

O WhatsApp por QR Code passa a usar o WAHA 2026.10.1 (`latest-2026.10.1` em x86 e `noweb-arm-2026.10.1` em ARM64), fixado por digest. A versão anterior, 2026.7.2, corria o Node 24.11.1, vulnerável ao CVE-2026-111497 (Node2Shell); a nova traz o Node corrigido. A atualização troca a imagem sozinha só para quem estava no pino anterior do próprio produto; quem escolheu outra imagem do WAHA (o WAHA Plus, por exemplo) continua com ela. Os números pareados continuam pareados: a versão nova lê as sessões gravadas pela anterior no mesmo volume, sem novo QR Code.
