---
impacto: nada_mudou
secao: corrigido
titulo: O WAHA do ambiente de desenvolvimento passa a fixar a mesma versão da produção
---

O `docker-compose.yml` — o `docker compose up -d` de quem desenvolve — subia `devlikeapro/waha:noweb`, uma tag **móvel**: a versão que rodava era a que o upstream tivesse publicado naquele dia. Foi assim que a 2026.7.2 chegou sem nenhum PR e, em 30/11/2026, o WhatsApp passou a recusar o WhatsApp Web que ela anuncia (`2.3000.1043857760`): a sessão NOWEB conectava, tentava registrar o dispositivo e caía em `Connection Failure` antes de chegar ao QR, com o diálogo de Conexões parado em «Preparando o código…». A produção já tinha saído dessa versão (hoje `latest-2026.11.1` em x86 e `noweb-arm-2026.11.1` em ARM64, com `WAHA_NOWEB_WA_VERSION=auto-web`); faltava o ambiente de desenvolvimento. Ele agora usa `noweb-2026.11.1`, a mesma versão, e `tests/unit/waha-versao-canonica.test.ts` compara por regex todos os pontos que declaram a imagem — compose de desenvolvimento, de produção, o local, o workflow de e2e e o kit do instalador — reprovando tag sem versão, versão divergente e as versões já provadas quebradas (2026.7.2, recusada pelo WhatsApp; 2026.10.1, que conecta e envia mas para de receber no NOWEB). Para quem já roda nada muda: a produção e o instalador continuam na 2026.11.1, e o `.env` de quem instalou não é tocado.

O que a cerca **não** prova: ela lê configuração, não protocolo. Que a sessão chega a `SCAN_QR_CODE` e que o número pareia continua dependendo de um WhatsApp real e de a versão do WhatsApp Web anunciada estar aceita — por isso o `WAHA_NOWEB_WA_VERSION=auto-web` segue no compose, e nenhum teste desta suíte substitui uma leitura de QR de verdade.
