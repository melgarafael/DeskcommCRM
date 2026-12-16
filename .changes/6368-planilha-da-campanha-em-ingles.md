---
impacto: nada_mudou
secao: corrigido
titulo: A planilha da Nova campanha e o gatilho do Instagram aparecem em inglês
---

Com a interface em English, o cartão que sobe a planilha em Campanhas › Nova campanha e o
recibo dos contatos que entraram pela lista saíam em português, porque seis frases da tela
não tinham entrada em `lib/i18n/traducoes/en.json`. O rótulo do gatilho de comentário no
Instagram na aba Automações tinha o mesmo buraco e agora também tem tradução. Nada muda para
quem usa o sistema em português.

Contribuição de @chaitanya-y20, a partir da issue #6368.
