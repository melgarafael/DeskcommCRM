---
impacto: nada_mudou
secao: alterado
titulo: As imagens do app, do worker e do voice-agent passam a usar o Node 22.23.5 fixado por digest
---

As imagens `deskcommcrm`, `deskcomm-worker` e `deskcomm-voice-agent` deixam de partir da tag flutuante `node:22-alpine` e passam a partir de `node:22.23.5-alpine` fixada por digest. A 22.23.5 já traz a correção do CVE-2026-111497 (Node2Shell, publicada na 22.23.4), e o digest garante que toda versão publicada sai com o mesmo runtime, sem depender do dia em que a imagem foi construída. Quem atualiza pela via normal (`update.sh`) não precisa fazer nada.
