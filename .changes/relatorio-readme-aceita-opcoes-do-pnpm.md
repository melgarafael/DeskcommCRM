---
impacto: nada_mudou
secao: corrigido
titulo: O relatório de traduções dos READMEs aceita os comandos documentados com pnpm
---

Quem mantém as traduções já pode usar `pnpm defasagem:readmes -- --traducao README.es.md` para conferir o espanhol. Antes, o comando parava no separador `--`. O relatório continua apenas avisando por padrão. Com `--falhar`, a mensagem agora informa o código de saída 1 quando há diferenças. Crédito: @samirhvbr.
