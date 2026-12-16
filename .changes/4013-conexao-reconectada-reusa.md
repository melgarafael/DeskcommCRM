---
impacto: nada_mudou
secao: corrigido
titulo: Número que volta por outra conexão reusa a conversa do cliente, com o mesmo agente e a mesma distribuição
---

Quando o mesmo telefone voltava a falar por **outra conexão** de WhatsApp (a
empresa trocou a API oficial pelo QR, ou abriu uma conexão nova para o mesmo
aparelho), cada cliente ganhava uma **conversa nova** — numa instalação real,
três conversas com o mesmo vendedor para a mesma pessoa — numa conexão que nunca
tinha sido configurada: **sem agente de IA**, **sem regra de distribuição** e
**em pré-go-live**. A IA respondia de três formas diferentes conforme a conexão
por onde o cliente escrevia.

Agora a conversa **é a mesma**: quando a mensagem chega pela conexão nova, a
conversa que já existia na conexão antiga **muda de conexão** em vez de nascer
outra. O dono, o status e todo o histórico continuam os mesmos, e as mensagens
seguem carimbadas com a conexão por onde passaram. O identificador da thread no
provedor anterior é zerado, porque a conexão nova nunca viu aquela thread.

Junto com a conversa, a conexão nova recebe a **configuração** da anterior: o
agente de IA publicado que atendia o número, a regra de distribuição (modo,
destino padrão e responsáveis) e o estado de pré-go-live. E a conversa que
**nasce** (quando não havia nenhuma para reusar) herda as mesmas três peças.

Essa herança **continua valendo depois que o dono republica o agente na conexão antiga**: a publicação leva para a versão nova os vínculos versão↔número da
versão anterior quando a nova não declara os seus, e os guards de herança
passam a considerar só o vínculo da versão publicada vigente — vínculo de
versão já substituída não faz a conexão nova parecer configurada.

Especialista de **roteador ativo** sem número próprio não é ligado ao número novo: como a versão dele não atende a conexão de origem pelo número, nem a herança nem o reuso (as duas conexões declarando o mesmo telefone) criam vínculo versão↔número na conexão nova. A conexão nova fica sem agente, com o portão fechado e o seletor vazio, até o dono configurar.

A regra vale só para a **troca de conexão**: a conexão de origem precisa ter
saído do ar (`STOPPED`/`FAILED`/…, nunca `WORKING`) e, quando as duas declaram
telefone, tem de ser o mesmo número canônico. Duas conexões de números
**diferentes**, ambas no ar, continuam independentes, cada uma com o seu agente e
a sua distribuição; o cliente que já tem conversa na conexão nova continua com
ela, e a antiga não é tocada. Nada é fundido, nada é migrado entre sessões e
nenhuma conversa é apagada; conexão que já tem configuração própria não é
sobrescrita, e agente arquivado não é herdado (a conversa abre normal, sem
agente, em vez de apontar para um agente fora do ar).
