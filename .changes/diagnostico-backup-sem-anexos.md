---
impacto: nada_mudou
secao: corrigido
titulo: Diagnóstico do servidor único avisa quando faltam anexos no backup mais recente
---

Um dump recente do banco podia aparecer como saudável no diagnóstico mesmo quando o arquivo de anexos correspondente estava ausente ou vazio. O healthcheck agora mostra essa pendência e orienta a conferir o Storage e executar um novo backup.
