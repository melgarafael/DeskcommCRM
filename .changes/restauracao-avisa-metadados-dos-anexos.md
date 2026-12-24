---
impacto: nada_mudou
secao: corrigido
titulo: Restauração avisa quando os metadados dos anexos não conferem
---

Ao restaurar um backup single-server com o arquivo de anexos correspondente, o kit compara com o dump a quantidade de objetos e buckets do Storage antes de reaplicar o baseline. Se houver diferença ou a contagem falhar, o aviso identifica a tabela e o resultado da conferência. A extração dos arquivos e a retomada do sistema seguem normalmente.
