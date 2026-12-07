---
impacto: nada_mudou
secao: corrigido
titulo: A poda dos arquivos da abordagem passa a esperar a campanha parar, e não a idade do arquivo
---

Os arquivos que ficam no bucket quando a mídia da primeira abordagem é trocada antes de a campanha ser salva já eram removidos depois de uma carência de sete dias. Só que essa carência contava a idade do **arquivo**: um arquivo enviado semanas antes continuava velho aos olhos da poda, mesmo quando a campanha que o usava tinha sido retomada na véspera — e o material sumia enquanto a abordagem ainda estava na fila do canal. Agora a remoção exige as duas coisas: o arquivo precisa estar fora da carência **e** as campanhas da empresa precisam estar paradas há mais de sete dias. Campanha em envio (status ativa) segura a poda por si só, porque o envio diário não regrava o carimbo da campanha a cada mensagem. Empresa sem campanha nenhuma continua com a regra antiga, contada pela idade do arquivo. Nada muda para quem não tem arquivo órfão: nenhuma migration, nenhum ajuste de configuração, e a poda nunca passa a apagar mais do que apagava antes.

Contribuição de @webtecnica (#5331, item 4; acompanha o #5387).
