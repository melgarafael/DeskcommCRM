---
impacto: nada_mudou
secao: alterado
titulo: A atualização feita por SSH diz que a versão da tela confirma no próximo heartbeat
---

Numa atualização rodada à mão no servidor (`bash hostgator-setup-kit/update.sh --to <tag>`), o
`current_version` do banco **não** é escrito por este script: quem renova o retrato do host é o
`agent.sh`, que é o **pai** da execução quando a atualização vem do painel. Pela linha de comando não
há ninguém para gravar até o cron do host (`*/5`) rodar — e nesses minutos o painel oferece a versão
que já está no ar, embora a atualização tenha terminado com sucesso.

A mensagem final passa a nomear isso, **só no caminho de fora**: o `update.sh` já sabe distinguir os
dois casos pelo cadeado (`$TRAVA_PROPRIA`), então quem atualiza pelo painel não vê a frase — lá ela
não se aplica, porque o próprio painel cobre essa janela: enquanto o heartbeat não chega, ele assume a
versão do run que terminou bem (`lib/system/update-run.ts`). Não há mudança de comportamento
nem de estado: é uma linha de saída, no mesmo lugar onde o arquivo já avisa sobre o build local e
sobre o pin que faltava.

Medido em duas janelas reais nesta VPS (`1.147.0` e `1.148.0`): depois do update por SSH o
`system_version` ficou uma release atrás até `agent.sh` ser chamado, e `bash hostgator-setup-kit/agent.sh`
da raiz do projeto (`rc=0`, silencioso) confirmou em ~15 s. Relaciona-se ao #1101 pela superfície (a
tela afirmando versão que não corresponde ao que roda), mas não é o mesmo caso: lá o heartbeat **para**
por dias, aqui é a janela normal de até 5 minutos.

Contribuição de @webtecnica.
