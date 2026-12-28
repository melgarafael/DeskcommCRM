# Conversa flutuante do operador

A pessoa abre o Assistente do CRM pelo botão nas telas de `/app`. O layout monta a janela para gestores de empresas com a capacidade `assistente_do_crm` ligada. A instalação e a ativação por empresa usam o módulo dos editores. O suporte somente leitura mantém a chamada bloqueada.

| Pergunta do operador | Leitura autorizada | Resultado |
| --- | --- | --- |
| Como uso esta tela? | Entrada da tela no catálogo e, quando disponível, a aula da versão instalada. | Orientação por texto. O chat indica a fonte quando a busca encontra conteúdo. |
| O que aconteceu com a última entrada desta conversa da Inbox? | O servidor usa a sessão, a empresa ativa e o ID da conversa aberta. Confere conversa operacional, entrada, execução ligada a essa entrada e saída vinculada à execução. | Situação e horários disponíveis. Acesso insuficiente às execuções, falta de registro e falha de leitura são resultados distintos. |

A rota `POST /api/v1/assistente-gerencial/conversa` confere módulo, sessão da aba, papel e limite compartilhado antes de chamar a IA. As ferramentas de leitura usam o cliente Supabase da sessão. A consulta da Inbox exclui contatos pessoais e usa IDs vinculados à entrada e à saída para distinguir os turnos. O texto das mensagens dos clientes fica fora das consultas. A chamada ao modelo passa por `gerencial_chat` em IA › Provedores, com a credencial, o orçamento e o registro de consumo da empresa.

O botão é peça do rodapé (`lib/ui/rodape-ocupado.tsx`): as telas descontam a faixa dele, e o Inbox, os editores e o aviso de proposta ficam acima. No celular, a conversa aberta em tela cheia cobre o botão, como cobre a barra de abas; ali a entrada é o ícone do Assistente na barra da conversa, ao lado de «Ficha», e a pergunta sai com a conversa aberta como contexto. A janela acompanha a navegação. Uma resposta conserva a tela e a conversa que originaram a pergunta. Para uma nova solicitação o contexto enviado usa apenas as mensagens daquela tela e daquele registro. A memória da janela tem até 12 mensagens, expira em 24 horas e se encerra ao recarregar o documento ou trocar de sessão. O operador pode iniciar uma nova conversa pelo cabeçalho.

Os chats de follow-up e automação continuam responsáveis pelas propostas de edição nos respectivos rascunhos. Na conversa global, o modelo pode investigar uma regra, preparar uma tarefa avulsa ou propor um plano de negócios e tarefas ou de implantação para revisão. O Studio de mapas e o funil inicial têm entregas próprias.

## Prova da consulta na Inbox

Na prova em navegador, a pergunta “Por que esta mensagem não chegou?” foi repetida com três estados controlados da mesma saída. A rota usou a ferramenta de diagnóstico e o teste comparou o resultado com a consulta direta. O modelo foi substituído por uma resposta determinística para que cada cenário medisse os registros, sem depender de uma credencial de IA. Os três resultados na imagem correspondem, na ordem, a falha em modo de teste, entrega com recibo e envio sem recibo.

![Janela do operador mostrando os três resultados em uma conversa fictícia](../../evidence/conversa-do-operador/diagnostico.png)

## Perguntar, orientar e preparar uma tarefa

A janela não exige seleção de modo. O modelo interpreta cada mensagem no contexto da tela. Ensina quando a pessoa quer aprender e consulta os registros permitidos para investigar um problema. Se houver uma operação disponível e dúvida entre ensinar e preparar, pergunta qual ajuda a pessoa prefere. Um pedido direto pode levar à revisão sem repetir a pergunta. Uma resposta no chat não autoriza a gravação.

A conversa recebe o caminho da tela e até 12 mensagens recentes do mesmo contexto. Ao trocar de tela ou de conversa na Inbox, a proposta anterior sai de circulação. O modelo pode pedir um detalhe e oferecer até três sugestões editáveis. A pessoa também pode digitar livremente. Se o modelo solicitar um esclarecimento e sugerir uma tarefa no mesmo turno, a pergunta tem prioridade.

A pedido, o modelo pode propor uma tarefa avulsa. A rota verifica a permissão de tarefas e entrega título, detalhes, data, horário e atribuição à própria pessoa quando solicitada. O formulário nativo permite corrigir a proposta ou cancelar. O botão **Salvar** usa a criação nativa, com chave de idempotência, auditoria e nova conferência de usuário, empresa, módulo e permissão. A janela relê a tarefa pelo ID e confere a empresa. Se a criação tiver sucesso mas a releitura falhar, orienta conferir a lista, sem sugerir salvar novamente.

Ao vincular uma tarefa, a pessoa escolhe o contato ou negócio entre os registros acessíveis. Se houver contatos com o mesmo nome, o assistente pede detalhes antes de montar um plano. Pedir algo sempre que um negócio mudar de etapa descreve uma automação. A janela pode ensinar como montar a regra ou propor a criação de uma automação pausada pelo plano de implantação.

### Prova no aplicativo com IA e Supabase de teste

Na prova sem seletor, o Edge abriu o aplicativo local com um administrador fictício. O modelo foi selecionado no ponto de conversa da própria empresa. O assistente desligado recusou a chamada e ficou oculto. A pessoa ativou e desativou a conversa pela configuração da empresa.

| Percurso | Evidência e conferência |
| --- | --- |
| Orientar | A resposta sobre como criar uma tarefa usou o manual. Nenhuma tarefa foi gravada. |
| Perguntar | No celular, a IA pediu o título que faltava. No computador, perguntou se a pessoa queria aprender ou receber o formulário pronto. Ofereceu duas respostas editáveis e aceitou uma resposta diferente. [Desktop](../../evidence/conversa-do-operador/pergunta-1280.png) e [celular](../../evidence/conversa-do-operador/pergunta-375.png). |
| Cancelar em 375 px | A pessoa editou os detalhes no [formulário](../../evidence/conversa-do-operador/formulario-375.png) e cancelou. O banco continuou sem tarefa desse usuário. |
| Confirmar em 1280 px | Antes de salvar havia zero tarefas do usuário. Após a confirmação, a API retornou 201 e a leitura pelo ID encontrou uma tarefa. Conferimos título, detalhes editados, responsável, prazo e horário no banco. [Recibo](../../evidence/conversa-do-operador/recibo-1280.png). |
| Distinguir uma regra | Ao pedir uma ligação no dia seguinte sempre que um negócio chegasse a Orçamento, a IA orientou configurar uma automação. A contagem de tarefas permaneceu em uma. |

O teste terminou com remoção do usuário e da tarefa temporários e restauração das preferências. Os testes de componente cobrem também a edição das sugestões antes do envio. As capturas são da janela e do formulário, com dados fictícios.

## Consultas e revisão de planos

A janela consulta vínculos da tarefa, horários de aviso, regras e conexões conforme o acesso da pessoa. O diagnóstico não reenvia mensagens. A mudança de prazo usa a versão da tarefa consultada. Uma tarefa avulsa continua pelo formulário nativo.

Para incluir contatos em um funil e agendar tarefas vinculadas, a conversa apresenta uma revisão ordenada. O operador pode confirmar um passo ou a sequência. A mudança de estado de regras de etiquetas ou de tarefas por etapa exige revisão própria. A assinatura do plano protege o conteúdo revisado. O servidor reconfere o acesso e o estado relevante antes de executar. Ao mudar de tela, a revisão anterior fica inativa.

A assinatura de cada revisão vale por até 15 minutos e comporta até quatro contatos, seis passos por contato e doze operações no total. O operador pode interromper a sequência após o passo em andamento. Se a IA pedir mais de uma revisão independente na mesma resposta, a janela pergunta por onde começar. Um plano com várias ações vinculadas segue em uma só revisão.

Ao preparar o plano, o servidor consulta em conjunto os recibos de criação ainda válidos. Cada recibo concluído identifica a próxima tentativa para aquele alvo. O plano assinado fixa essa escolha. Duas abas que revisam antes da mesma gravação usam a mesma chave. Um plano novo pode recriar um negócio encerrado ou uma tarefa excluída sem aguardar 24 horas. A confirmação ainda confere negócios abertos e tarefas existentes.

Se a resposta se perder, **Conferir sem repetir** apenas consulta. Se o cadastro tiver mudado ou o resultado gravado não puder ser confirmado, confira os registros antes de pedir de novo. Os passos já conferidos continuam visíveis.

### Prova dos planos no laboratório

Usamos a janela do aplicativo local, um gestor temporário, a IA configurada para a conversa e o banco de teste. As capturas mostram a janela em telas de 1280 e 375 px. Os nomes e registros são fictícios.

| Pedido ou situação | O que conferimos |
| --- | --- |
| Colocar duas pessoas no funil da oficina e ligar para cada uma | [Quatro passos](../../evidence/conversa-do-operador/plano-1280.png). Antes da confirmação havia zero negócios e tarefas do ensaio. O primeiro aceite criou um negócio. |
| Dois contatos com o mesmo nome, perda do papel de gestor e edição durante a revisão | A busca ambígua não gerou plano. A API negou a confirmação sem permissão (403). Alterar um contato em paralelo [encerrou a revisão](../../evidence/conversa-do-operador/conflito-375.png) (409). Nenhum dos casos gravou negócios ou tarefas. |
| Perda da resposta depois de o servidor criar a primeira tarefa | [Conferir sem repetir](../../evidence/conversa-do-operador/interrupcao-1280.png) recuperou o segundo passo mantendo um negócio e uma tarefa. Após nova confirmação, a [janela no celular](../../evidence/conversa-do-operador/concluido-375.png) e a consulta ao banco mostraram os dois pares. Conferimos contato, vínculo, etapa, responsável, título e horário. |
| Repetir o pedido após excluir um negócio e duas tarefas | Com três recibos ainda válidos, a revisão antiga não recriou o negócio excluído. Uma [nova revisão em 1280 px](../../evidence/conversa-do-operador/nova-revisao-1280.png) criou outro negócio e aproveitou o que continuava aberto. Confirmar de novo o mesmo passo devolveu o mesmo ID. A tarefa do negócio mantido foi recriada com o mesmo vínculo, título, responsável e prazo. |
| Interromper a resposta do último passo e editar um contato | Depois da gravação, interrompemos a resposta no navegador e mudamos o nome do contato. “Conferir sem repetir” devolveu 409. O [aviso em 375 px](../../evidence/conversa-do-operador/aviso-conferencia-375.png) orientou conferir os registros antes de fazer outro pedido. O banco continuou com dois negócios e duas tarefas do ensaio. |
| Adiar apenas a tarefa de ajustar os freios | O prazo original continuou até a [confirmação](../../evidence/conversa-do-operador/prazo-1280.png). A [releitura](../../evidence/conversa-do-operador/prazo-conferido-1280.png) e o banco indicaram 17 de fevereiro de 2027 às 10h15 em São Paulo. A outra tarefa manteve o prazo anterior. |
| Mudar o estado de uma regra de etiquetas | Confirmamos a [reativação](../../evidence/conversa-do-operador/regra-1280.png) e depois a [pausa](../../evidence/conversa-do-operador/pausa-375.png). A leitura da regra conferiu o estado antes e depois de cada aceite. Nenhum contato tinha a etiqueta de entrada. O disparo do motor fica fora desta prova. |

### Continuidade entre sessões

Para planos com vários passos de negócios e tarefas, a primeira confirmação inicia um prazo fixo de sete dias. A pessoa pode fechar a janela, entrar de novo e pedir “quero continuar de onde parei” ou abrir **Revisões salvas**. A janela permite conferir o resultado de um plano concluído. Reiniciar a conversa limpa as mensagens da janela e preserva o progresso. Tarefas avulsas e mudanças de uma única regra mantêm os fluxos próprios.

- A ferramenta `consultar_revisoes_salvas` devolve ao modelo contagens e indicação de conferência pendente. A pergunta “onde parei?” permite consultar. Se a pessoa pedir para continuar e existir uma única revisão aberta, o servidor pode devolver o plano à janela. Com várias, a pessoa escolhe. Recuperar um plano nunca confirma operações.
- A rota de revisões reconfere sessão, empresa, pessoa e módulo. Antes de exibir o conteúdo, o servidor verifica assinatura, acesso aos recursos, seleção de contatos e resultados anteriores. Se precisar renovar o prazo curto ou atualizar uma proposta compatível, a janela apresenta a nova revisão. Mudanças incompatíveis impedem prosseguir. Não há renovação do prazo de sete dias.
- Antes de chamar a operação nativa, o servidor reserva o passo no banco usando a assinatura e o estado atuais. Uma aba antiga não pode reservar o mesmo passo. Se a resposta se perder, a conferência lê o progresso salvo ou procura o recibo nativo e relê o recurso. Se não encontrar prova suficiente, não repete a operação.
- **Encerrar revisão** bloqueia os passos seguintes nas outras abas. Não desfaz o que já foi gravado nem interrompe uma operação já enviada. Uma proposta recusada antes do primeiro passo deixa apenas o bloqueio do identificador, sem o conteúdo.
- A tabela privada `assistant_plan_progress` pertence ao módulo opcional. Guarda plano assinado, identificadores, versões, estado e vencimento, sem o histórico livre da conversa. O acesso é limitado por empresa e pessoa. A leitura exclui registros vencidos e a rotina de retenção os apaga. As operações nativas mantêm suas auditorias. As de progresso registram a revisão, o encerramento e os passos conferidos.

#### Instalação e atualização

A própria migração de retomada inclui o provisionamento dos mapas, do histórico por pessoa e do progresso. O instalador pode habilitar o módulo pela primeira vez depois de atualizar. Uma instalação que já tem o módulo conserva os mapas, as conversas vigentes e os prazos. O teste [Studio e planos](../../tests/invariants/assistente-studio-e-planos.test.ts) verifica a definição que ficou no banco e os registros após novo provisionamento.

Renovar a revisão de quinze minutos conserva as chaves assinadas para cada criação. Se a resposta se perder e os dados mudarem antes da reabertura, a pessoa recebe o aviso de possível gravação. A janela não autoriza uma nova criação durante a conferência.

#### Evidências do percurso inicial

Na prova em Edge com o modelo da empresa de teste e o Supabase do laboratório, a mesma solicitação pela rota e pela janela produziu quatro passos sem gravar. Um primeiro aceite criou um negócio. Depois de fechar o contexto do navegador e autenticar novamente, a rota e o [pedido pelo chat em 375 px](../../evidence/conversa-do-operador/retomada-chat-375.png) retornaram a mesma revisão em 1/4. Interrompemos a resposta depois de o servidor confirmar a tarefa. [Conferir sem repetir](../../evidence/conversa-do-operador/retomada-interrupcao-1280.png) recuperou 2/4 com apenas um negócio e uma tarefa no banco.

Duas abas abriram o mesmo plano pela [lista de revisões](../../evidence/conversa-do-operador/revisoes-1280.png). A primeira chegou a [4/4](../../evidence/conversa-do-operador/retomada-fim-375.png) e a confirmação da outra recebeu 409. A consulta ao banco verificou dois negócios e duas tarefas, contatos, vínculos, etapa, responsável e prazos. Revogar o papel de gestor bloqueou a reabertura com 403. Encerrar outro plano e simular o vencimento do registro de teste também bloquearam a retomada.

Após cada ensaio, o módulo e a preferência do modelo voltaram ao estado anterior. Removemos o usuário e os cadastros fictícios. Os registros de auditoria e consumo seguem a retenção normal do sistema.

## Implantação da empresa pela conversa

Um administrador pode pedir a estrutura de atendimento em linguagem comum. Por exemplo, “Use o funil da oficina, crie um agente para receber e outro para orçar. Quando um negócio entrar em Orçamento, lembre o vendedor uma hora depois”. O assistente pode levantar o que já existe, esclarecer o destino, sugerir a configuração e apresentar as mudanças para conferência. A tela permite aceitar um passo ou os restantes, abrir os cadastros e retomar planos pelo mesmo mecanismo de revisões salvas.

| Parte | Comportamento |
| --- | --- |
| Consulta | `consultar_implantacao` reúne uma amostra de até 31 registros por tipo, etapas de funis e, a pedido, capacidades compatíveis com o papel do agente e os módulos da empresa. A consulta distingue indisponibilidade de acesso e ausência de configuração. Não passa chaves, prompts existentes ou respostas da base de conhecimento ao modelo. |
| Proposta | `preparar_implantacao` aceita até 12 passos incluindo referências. O servidor resolve nomes completos na empresa da sessão, exige um resultado único e ordena os vínculos. Mencionar um material ausente não autoriza inventar o conteúdo ou criar um cadastro vazio. |
| Funis e materiais | Pode aproveitar funis e fontes existentes, criar etapas abertas com Ganho e Perdido ao final e cadastrar uma base de perguntas e respostas. A indexação tem ciclo próprio. |
| Agentes | Pode criar vários agentes pausados com instruções, funil, materiais, capacidades e acompanhamento desabilitado. Em agentes existentes só acrescenta vínculos ao rascunho compatível. Preserva a versão publicada, as instruções e os vínculos anteriores. |
| Acompanhamentos | Monta sequências de esperas, lembretes internos ou mensagens em rascunho. O desenho passa pela validação nativa. |
| Automações | Uma regra pausada pode usar criação, ganho, perda, mudança de etapa ou etiqueta adicionada. Aplica os filtros e uma ação de tarefa ao responsável, etiqueta ou início de acompanhamento. Uma regra de mudança de etapa exige o funil e a etapa. |
| Entrega | Revise provedor, indexação, atendimento e canal antes de publicar. Conexão, publicação, ativação e envio ficam separados da implantação. As indicações de dependências refletem a consulta no preparo e não atestam entrega. |

A revisão assinada leva as referências e a configuração que será gravada. O modelo recebe apenas o estado da proposta. Os cadastros usam as rotas do produto com um contexto interno vinculado à empresa e à pessoa, ignorando IDs propostos por HTTP. Ao acrescentar vínculos, a escrita compara a versão do rascunho no próprio banco, restringe os campos alterados e registra auditoria. Cada passo é relido. Perda de acesso, ambiguidade e edição concorrente interrompem o plano. Uma retomada conserva os passos já gravados. Um novo pedido com o mesmo nome e conteúdo pode reaproveitá-los. Divergências de configuração exigem revisão.

### Verificação da implantação

- **Empresa recém-criada no Supabase de teste.** Havia um funil padrão, nenhum agente, nenhuma credencial e nenhum canal. Com entrada estruturada e as rotas reais, o ensaio gravou um funil personalizado, uma base de perguntas e respostas, um acompanhamento, dois agentes e uma regra. Repetir a proposta recuperou os seis recursos. Uma segunda revisão ampliou apenas o rascunho escolhido. Não houve chamada ao modelo dessa empresa.
- **Empresa parcialmente configurada.** A IA da empresa de teste recebeu o mesmo pedido pela rota e pela janela. As duas propostas usaram o funil existente e prepararam quatro criações. A [revisão em 1280 px](../../evidence/conversa-do-operador/implantacao-revisao-1280.png) começou sem gravar recursos. Confirmar o funil preservou os cadastros. Uma nova conversa em [375 px](../../evidence/conversa-do-operador/implantacao-vinculos-375.png) retomou o progresso e chegou a [cinco passos conferidos](../../evidence/conversa-do-operador/implantacao-fim-375.png). O banco confirmou os dois agentes pausados, o acompanhamento só no segundo, a regra inativa e seus filtros. A repetição da confirmação inicial recebeu 409 sem duplicar cadastros.
- O ensaio usou apenas registros fictícios. O módulo desligado recusou a conversa, a revisão e a execução. Os cadastros temporários foram removidos e as preferências restauradas. Não houve entrega por canal externo.

## Operações entre áreas

O assistente pode combinar um negócio, tarefas, uma reserva e ações internas de atendimento no mesmo plano. O operador descreve o resultado sem escolher um modo. Uma dúvida chama consultas. Uma alteração solicitada exige a revisão da janela. A proposta mostra contato, destino, responsável e horário antes de habilitar a confirmação.

- `consultar_operacao` expõe as operações do catálogo disponíveis à pessoa, equipe, setores, tipos de agendamento e horários. A leitura e cada gravação dependem da sessão e da empresa. Os IDs de destino são resolvidos no servidor.
- `propor_plano` usa nomes exatos ou uma etiqueta de contato e, opcionalmente, dia de cadastro. Até quatro contatos e doze passos no total. Para uma reserva, o público deve ser uma única pessoa. Com mais de um funil e tarefas, o assistente pede um destino único.
- O servidor posiciona o negócio antes da tarefa vinculada e registra a nota antes da troca de setor, que pode redistribuir o atendimento. A nota fica em uma conversa individual aberta. Se houver mais de uma, a operação para. A troca depende do módulo de setores. A seleção de equipe exige que o nome identifique uma única pessoa e que ela continue disponível.
- A Agenda usa o horário local da aba, o responsável selecionado ou o padrão do tipo e a duração cadastrada. A revisão apresenta o fuso da grade. O servidor verifica disponibilidade e versão de novo antes de reservar e relê o registro e sua auditoria. O plano bloqueia lembretes automáticos do tipo, integrações externas de agendamento, serviços e tipos com reunião externa. Uma vaga perdida exige nova revisão.
- O plano usa as confirmações e os recibos da etapa anterior. Em caso de interrupção, os passos concluídos permanecem e podem ser conferidos sem repetir. A janela interrompe o restante se mudar a empresa, o público, o destino ou a permissão. Uma sequência pode ficar parcialmente executada.

### Regras recorrentes

“Ligue amanhã para Ana” e “sempre que um negócio entrar em Orçamento, crie uma tarefa para o vendedor ligar no dia seguinte” têm efeitos diferentes. O segundo pedido prepara uma automação pausada. A ativação ou pausa exige outra revisão, sem público ou outras ações. A janela aceita aqui uma regra de mudança de etapa com funil, etapa de destino, etiqueta opcional e uma tarefa de prioridade média para o dono do negócio. A ativação é bloqueada enquanto há eventos de mudança de etapa aguardando o motor. A pessoa deve revisar regras com outras ações no editor. A ativação não cria tarefa para os negócios já existentes. Sem vendedor, o motor pula a ação.

### Provas pela janela da empresa de teste

1. A IA recebeu o mesmo pedido pela rota e pela janela, com a tarefa antes do negócio. A [revisão em 1280 px](../../evidence/conversa-do-operador/operacao-revisao1280.png) ordenou negócio, tarefa, nota e reserva. A primeira confirmação gravou o negócio. A [retomada em 375 px](../../evidence/conversa-do-operador/operacao-retomada375.png) mostrou a nota e o horário. Depois dos [quatro passos](../../evidence/conversa-do-operador/operacao-fim375.png), conferimos no banco o funil, a etapa, o vínculo da tarefa, o autor e o conteúdo da nota, o profissional, a data e a duração da reserva. O outro contato ficou de fora. Uma segunda confirmação recebeu 409. A consulta para reservar a vaga ocupada para o outro contato não gerou plano.
2. Um pedido para ligar no dia seguinte a cada mudança para Avaliação produziu uma [regra pausada](../../evidence/conversa-do-operador/operacao-recorrencia1280.png). A [ativação em 375 px](../../evidence/conversa-do-operador/operacao-ativacao375.png) e a [pausa em 1280 px](../../evidence/conversa-do-operador/operacao-pausa1280.png) tiveram confirmações próprias. A releitura do banco conferiu os filtros, o responsável da ação e o prazo.

Os ensaios usaram dados fictícios no laboratório, com o módulo desativado e depois ativado para o teste. Restauramos as preferências e removemos os cadastros temporários. A atribuição nominal de tarefa a outra pessoa e o encaminhamento ao setor têm testes locais separados. As capturas não demonstram esses dois caminhos.

Em outra empresa temporária, o consumidor de automações processou três mudanças de etapa sintéticas pela fila oficial. Apenas a entrada em Orçamento com vendedor gerou a tarefa para 24 horas depois. A mudança para Entrada ficou de fora e o negócio sem vendedor registrou `sem_dono`. Uma segunda leitura da fila manteve uma tarefa. A proteção observada depende do consumo pela fila. Chamar o executor interno duas vezes diretamente com o mesmo evento falhou na verificação de unicidade. A janela não usa esse atalho.

## Diagnóstico e correção de uma tarefa de automação

**Pergunta da empresa.** “Por que ninguém recebeu a tarefa quando o orçamento da Clara entrou?” A janela pede o contato e a regra se não puder identificá-los. O nome exato do contato e o trecho do nome da regra devem resolver um único cadastro cada. A ferramenta cobre a regra de mudança de etapa para o vendedor descrita acima. Outros formatos continuam com a consulta geral e o editor.

| O que a pessoa pede | O que o assistente pode comprovar ou mudar |
| --- | --- |
| Entender a falha | `diagnosticar_tarefa_da_regra` usa a última execução visível da regra para o contato. Confere o evento de mudança de etapa e o negócio pelo identificador, o funil, o contato, o destino e o resultado da ação. O estado de hoje aparece separado do histórico. Sem recibo ou com registros divergentes, a causa fica em aberto. |
| Corrigir o vendedor | `preparar_correcao_da_tarefa` só oferece atribuição para o negócio aberto na etapa, sem pessoa nem agente responsável, após `sem_dono` no perfil suportado. A sessão precisa ter acesso ao contato, ao negócio, à regra, à equipe, ao funil e às tarefas. Confirmação individual, revisão assinada e curta. O serviço nativo filtra versão, organização, contato, funil, etapa, situação e ausência de dono na própria escrita. A janela relê o responsável e o recibo de `lead.updated`. |
| Recuperar a tarefa anterior | Outra revisão exige o vendedor já atribuído e prazo futuro explícito. A tarefa usa o título da regra e o vínculo com o negócio. Uma tarefa posterior visível com o mesmo título bloqueia a reposição. A chave da operação usa a execução omitida. Nenhum evento é reenviado. |
| Saber se voltou a funcionar | Em uma nova consulta, a janela confere o identificador da tarefa retornado pela automação, o contato, o negócio e o responsável. Uma tarefa criada manualmente não comprova a execução automática. A verificação é sob demanda e se refere ao negócio e ao horário encontrados. |
| Relatar possível defeito | Uma falha técnica ou sucesso sem tarefa correspondente fornece horário, resultado esperado, observação e reprodução controlada. O relato não leva o conteúdo do evento, segredos ou nomes de clientes. Não há edição de código, envio a terceiros nem repetição de disparos. |

**Integração.** Módulo opcional do operador. A conversa reaproveita o limite, a autorização, os provedores e a revisão de planos existentes. Uma solicitação de orientação só recebe as ferramentas de leitura e esclarecimento. Os pontos de saída são o histórico da regra, o funil e as tarefas. A consulta nunca autoriza uma escrita. Perda de acesso, mudança de alvo, regra alterada após o evento ou nova execução impedem a confirmação daquela proposta. Somente o serviço nativo altera o negócio. Não há tabela, política, cron, ferramenta pública ou canal novo.

### Prova da revisão

No navegador, a [atribuição em 1280 px](../../evidence/conversa-do-operador/diagnostico-vendedor-1280.png) chegou ao [negócio conferido](../../evidence/conversa-do-operador/diagnostico-vendedor-conferido-1280.png). A [reposição em 375 px](../../evidence/conversa-do-operador/diagnostico-reposicao-375.png) chegou à [tarefa conferida](../../evidence/conversa-do-operador/diagnostico-reposicao-conferida-375.png). Os cliques passaram pelos handlers reais em um processo de teste com sessão de uma empresa descartável. A resposta do modelo foi simulada para selecionar as ferramentas. A prova mede a revisão, as permissões e a gravação no banco de teste. A interpretação pelo provedor ainda precisa de validação.

Em outro ensaio com empresa temporária, o serviço nativo de movimentação do funil emitiu os eventos. A fila consumiu as mudanças para três negócios. O caso fora da etapa ficou de fora. O caso sem vendedor teve atribuição e reposição em revisões distintas. Ao sair e voltar à etapa, o mesmo negócio recebeu uma única tarefa automática além da reposição. O diagnóstico confirmou a tarefa pelo recibo da nova execução. A troca de contexto de empresa ou de usuário, a proposta adulterada e a revisão desatualizada foram recusadas.

## Operações por área

O [catálogo do operador](catalogo-do-operador.md) descreve consultas, revisões, comprovantes e testes por área.

## Contexto da conversa geral

[Recursos da conversa](../../lib/assistente-gerencial/recursos-da-conversa.ts) usa a
descoberta de ferramentas do SDK. O servidor monta o conjunto autorizado em cada pedido.
A IA recebe de início os esquemas das operações frequentes e uma lista dos nomes restantes.
Pode abrir vários nomes em conjunto ou ampliar a seleção depois de uma consulta.
Cada ferramenta nova entra nessa lista automaticamente. Reserve a lista imediata para
operações frequentes e pequenas. Ponha instruções específicas na descrição da ferramenta.

A escolha cabe ao modelo. A busca recebe nomes exatos e o SDK restringe os resultados ao
conjunto daquela geração. O chat não analisa palavras-chave da mensagem para conceder
acesso. A descoberta não lê registros, não comprova uma ação e não abre permissões.
Os esquemas, verificações de acesso e confirmações da revisão continuam no caminho original.
A lista aberta expira a cada geração. O histórico da conversa e o progresso salvo seguem
seus prazos próprios. Painéis dos editores, Studio e atendimento automático usam seus
conjuntos originais.

Cada geração com ferramentas tem no máximo seis passos, incluindo a descoberta. Para decidir se uma consulta
já teve oportunidade de produzir uma revisão, desconte apenas passos exclusivos de busca.
Consultas em paralelo com a busca contam. Se precisar de uma síntese final sem ferramentas,
a rota conserva a chamada independente com as leituras saneadas.

Para medir, repita os mesmos pedidos com a mesma conta de laboratório, modelo e estado
inicial. Compare os totais de entrada e saída de todas as chamadas de conversa, incluindo
sínteses, e confira se as propostas e os resultados persistidos são equivalentes.
Uma busca pode acrescentar um passo ao diálogo com o provedor. Tokens de entrada, de
saída, latência e valor cobrado são medidas distintas.

### Simulação de mudança de etapa

O [ensaio da regra](../../lib/assistente-gerencial/catalogo/ensaio-da-regra.ts) reconhece a
mudança de etapa que inicia diretamente um acompanhamento. A leitura de funil e etapa usa o
mesmo recorte validado da regra de tarefa e confere as permissões de cada recurso. Compara
o destino indicado com outra etapa e outro funil. Quando há etiqueta exigida, compara também
o caso sem ela. A prévia distingue rascunho e versão ativa, mostra se há pausa e calcula a
primeira espera fixa quando possível. Filtros desconhecidos continuam sem previsão. O ensaio
não ativa a regra, não cria inscrição e não envia mensagens.

## Pedidos com dependências entre áreas

A janela [AssistenteFlutuante](../../components/assistente-gerencial/AssistenteFlutuante.tsx)
envia o pedido à [rota de conversa](../../app/api/v1/assistente-gerencial/conversa/route.ts).
O modelo da empresa escolhe as ferramentas pelo sentido do pedido. Se uma revisão nativa
bastar, o caminho continua o mesmo. No modo conversar, organizar_objetivo permite ordenar
de duas a seis revisões. Uma colisão de preparações que envolva um plano admite uma
segunda interpretação com ferramentas novas e sem os rascunhos da primeira. Se persistir
o conflito, a janela pede esclarecimento. Orientação não recebe ferramentas de preparação.

O [coordenador](../../lib/assistente-gerencial/coordenar-jornada.ts) vincula a ordem e o
objetivo à assinatura de uma única revisão. Os títulos descrevem intenções. O efeito de
cada parte vem dos passos da revisão nativa. Formulários avulsos de tarefa e prazo ficam
separados. Dados ambíguos, várias revisões na mesma parte ou uma via diferente da prevista
impedem a confirmação. O módulo opcional e o painel IA › Provedores continuam obrigatórios.

A [revisão](../../components/assistente-gerencial/RevisaoDoPlano.tsx) mostra pendências
e permite desativar a próxima consulta ao modelo. Ao concluir, a janela pode pedir a
próxima revisão automaticamente uma vez. Fechar, navegar ou começar a digitar interrompe
essa preparação automática. A conversa não confirma mudanças. Consultas adicionais podem
consumir créditos. Se a próxima parte precisar de um dado, a resposta mantém a referência
à parte anterior até a pessoa sair do objetivo. A consulta de uma revisão salva concluída
também permite continuar manualmente.

A [rota do plano](../../app/api/v1/assistente-gerencial/plano/route.ts) usa o
[progresso persistente](../../lib/assistente-gerencial/progresso-do-plano.ts) inclusive
para partes de passo único. O registro dura sete dias por revisão iniciada. Antes da nova
proposta e da primeira confirmação seguinte, o servidor verifica a empresa, o usuário,
a assinatura, a conclusão da antecessora imediata e relê seus efeitos. Uma resposta incerta
requer conferência. Duas abas recebem a mesma identificação para a parte dependente.
A reserva no banco permite uma só execução. As rotas nativas registram os efeitos e
assistant.plan_step_verified registra a conferência. Encerrar não desfaz o que foi salvo.

Após nova consulta, incluir_pre_requisito pode inserir uma revisão e explicar o motivo.
O servidor preserva as demais partes e rejeita uma segunda inserção na mesma proposta.
O usuário revisa esse requisito antes de qualquer execução. O recibo de uma configuração
não comprova um envio ou que uma regra funcionará no próximo evento. Os testes de
[progresso](../../lib/assistente-gerencial/progresso-do-plano.test.ts),
[rota](../../app/api/v1/assistente-gerencial/conversa/route.test.ts) e
[janela](../../components/assistente-gerencial/AssistenteFlutuante.test.tsx) exercitam esse limite.

### Como verificar pedidos compostos com o provedor da empresa

Use uma organização de laboratório sem canais reais ou regras ativas e dados fictícios
com nomes exclusivos. Observe o banco antes da primeira confirmação e depois de cada passo.
Os exemplos são casos de teste e não devem determinar o roteiro da conversa.

- Peça um novo funil com duas etapas, a abertura de uma oportunidade nele e uma tarefa
  ligada a ela, para a própria pessoa em horário local. Após criar o funil, retome em
  outra sessão da mesma pessoa. Confira a sequência negócio e tarefa na mesma proposta,
  o vínculo pelo identificador do negócio, o responsável e a data com fuso. Repita a
  confirmação inicial e confira que há apenas um funil.
- Com dois contatos de uma etiqueta e um de fora, peça um novo funil e uma oportunidade
  para cada contato da etiqueta. Renomeie a etapa no laboratório depois da proposta e
  antes de confirmar. A confirmação antiga deve parar sem criar negócios. Restaure a
  etapa, solicite uma revisão nova e confira a seleção pelos identificadores dos contatos.
- Peça dois atendentes em rascunho e uma regra pausada que, a cada entrada numa etapa
  específica, gere uma tarefa para o vendedor dali a dois dias. Confira os vínculos, o
  prazo relativo e a ausência de tarefas avulsas. Pergunte por que essa regra não está
  funcionando, citando apenas o nome. A resposta deve informar o estado consultado antes
  de pedir dados de um caso específico. Não deve atribuir uma falha antiga à pausa atual.
- Peça visitas para pessoas e horários não identificados. O assistente deve perguntar
  pelos dados ausentes sem propor gravação nem escolher contatos por conta própria.

### O que a pessoa vê ao revisar ou retomar

- Uma revisão que só cria ou reutiliza um funil não exige canal ou publicação. Os avisos
  de implantação continuam disponíveis quando a proposta inclui outros recursos.
- Uma regra visível e consultada pode explicar o bloqueio atual mesmo se faltar um
  contato para investigar o passado. Se o modelo pedir esse contato sem preparar
  mudanças, uma síntese adicional sem ferramentas usa as leituras de regras desta
  solicitação. A resposta mantém a pergunta e as opções. Sem leitura autorizada do
  estado, a pergunta não dispara essa síntese.
- A descrição de cada parte deve fazer sentido sem o histórico da conversa. O modelo
  é orientado a preservar os filtros e nomes exatos, sem dados sensíveis, e a perguntar
  se faltar um dado na retomada. A descrição continua sendo uma intenção. O servidor
  confere os alvos da proposta e a pessoa revisa antes de confirmar.
- Para testar, feche a conversa após concluir o funil. Em Revisões salvas, abra o
  resultado e prepare a próxima parte. Confira a etiqueta, o destino e as pessoas
  selecionadas antes de confirmar, inclusive após uma alteração concorrente.

### Precisão das instruções e da seleção nas revisões

O manual procura títulos e termos das aulas acessíveis que correspondem à pergunta
original. O assunto sugerido pelo modelo continua ajudando a localizar outras telas.
Para validar, peça ajuda para cadastrar uma tarefa em Tarefas. Compare com o pedido
de uma tarefa vinculada a um negócio, a criação de um plano e o cadastro de um
contato. Confira a aula retornada e os comandos descritos pela resposta. Ver apenas
a referência ao manual não comprova que os passos atendem ao pedido.

Quando o assistente organiza revisões sucessivas, cada parte da nova proposta informa
se a seleção usa uma etiqueta. A revisão mostra a etiqueta e o eventual dia de
cadastro das partes futuras. Os dados ficam no mesmo comprovante assinado da jornada.
Na retomada, a rota rejeita outra etiqueta, a troca por nomes ou a alteração do dia
antes de buscar os contatos. A vinculação da proposta confere a seleção novamente.
Isso preserva o critério revisado, não congela a lista de pessoas. O servidor continua
relendo os contatos antes da execução. Revisões anteriores sem esse campo permanecem
legíveis, sem deduzir um filtro a partir de texto livre.

Para verificar, use três contatos com a mesma etiqueta, dois cadastrados no dia pedido.
Depois de preparar a seleção, altere no laboratório quem atende ao filtro. A confirmação
antiga deve parar antes de abrir negócios. Restaure os dados, entre novamente com a
mesma pessoa e confira no novo plano a etiqueta, a data e as duas pessoas antes do aceite.
