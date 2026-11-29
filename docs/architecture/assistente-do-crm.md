# Assistente do CRM

O assistente atende a pessoa que opera o aplicativo. O papel da sessão e a organização ativa acompanham cada consulta. Os editores de follow-up, automação e Studio continuam donos de seus rascunhos.

Na Inbox, a consulta de atendimento segue a última mensagem recebida da conversa selecionada até a execução associada e a saída indicada por aquela execução. A ferramenta confere acesso à Inbox e às execuções separadamente e exclui contatos pessoais. O modelo recebe estados e horários. A falta de vínculo ou de recibo deixa a entrega em aberto. Em instalações sem os campos calculados do modo automático, esse modo permanece desconhecido.

## Plano para cobrir o aplicativo inteiro

O comando `pnpm assistente:cobertura` cruza as entradas de navegação da versão instalada com as etapas abaixo e com as aulas distribuídas no curso. Ele sinaliza entradas novas e caminhos removidos. A coluna de aulas mede documentação disponível. A unidade de entrega funcional é uma operação concreta, como salvar e reabrir um follow-up, e uma tela pode envolver várias operações.

| Etapa | Trabalho | Jornada de aceite proposta |
| --- | --- | --- |
| 0. Inventariar | Partir das entradas do catálogo. Ao iniciar cada área, levantar também as subtelas, modais, rotas dinâmicas, workers e operações nativas que aquela área oferece. Registrar papel, módulo exigido, fonte de diagnóstico, ação, efeito externo e evidência de teste por operação. | Uma entrada nova ou removida após atualizar a versão aparece ao rodar o comando. Uma operação nova em tela existente entra na revisão do diff de APIs, editores e ferramentas. |
| 1. Agenda | Fechar o teste de gravação e releitura do responsável em uma instalação compatível. Em seguida cobrir disponibilidade, tipos, lista de espera e avisos, com a agenda e o fuso corretos. | Diagnosticar por que uma consulta não oferece horário, corrigir a causa identificada e verificar se o horário aparece para marcar. |
| 2. Follow-ups, automações e Studio | Completar o ciclo dos rascunhos nos três editores. Distinguir editar, salvar, testar, publicar e ativar. Preservar alterações simultâneas. | Montar um follow-up e uma regra de teste, salvar, reabrir e conferir a execução com dados fictícios. No Studio, reabrir o mapa e conferir blocos e conexões salvos. |
| 3. Atendimento e canais | Seguir um atendimento do recebimento à fila, ao responsável, à execução e ao envio. Incluir Inbox, Radar, casos, conexões, telefonia e passagem entre atendimento humano e automático. | Diante de “o Instagram não respondeu”, identificar a conversa e o último evento comprovado, oferecer a correção permitida e conferir o próximo evento. Informar quando falta evidência do provedor. |
| 4. Operação comercial | Cobrir contatos, empresas, pessoas, funis, oportunidades, tarefas, prospecção, campanhas, cadências, propostas, catálogo, importações e operações comerciais dos módulos instalados. | Criar um contato de teste com tratamento de duplicidade, abrir uma oportunidade, definir uma próxima tarefa e conferir os três vínculos ao reabrir o CRM. Campanhas, importações e ações em lote precisam de prévia do alcance. |
| 5. Configuração e operação da IA | Trabalhar nos recursos que o operador já administra no CRM, incluindo roteadores, conhecimento, memória, agentes, credenciais, execuções e consumo. Usar diagnósticos e versões do produto. | Encontrar a versão de configuração usada em um atendimento, preparar uma correção em rascunho e comparar o teste antes e depois. O operador fornece credenciais pela superfície segura do CRM. |
| 6. Análise | Cobrir indicadores, conversões, metas, anúncios, atividades, painéis e relatórios. Especificar fonte, período, fuso e filtros. | Responder por que um indicador mudou, reproduzir os totais no relatório nativo e distinguir uma causa comprovada de uma hipótese. |
| 7. Organização, integrações e governança | Cobrir equipe, papéis, marca da organização, preferências, cobrança, integrações, extensões, privacidade e gestão delegada de clientes conforme o papel da sessão. | Testar a mesma solicitação com gestor autorizado, pessoa sem permissão, vínculo revogado e outra organização. Confirmar o efeito e o ator na auditoria. |
| 8. Primeiro acesso | Compor as operações já verificadas em um plano de implantação por empresa. Registrar passos concluídos e dependências, como conectar um canal. | Interromper no meio, retomar e verificar que nenhum recurso foi duplicado. Mostrar o que ficou configurado e o que ainda depende da pessoa ou do provedor. |

Para cada operação, marcar separadamente **orientação documentada**, **consulta real**, **ação integrada** e **jornada comprovada**. Ação de leitura pode terminar numa resposta conferível. Ação de escrita exige validar a organização e o papel no servidor, pedir os dados que faltam, usar o mecanismo nativo, auditar e reler. Para envio ou processamento assíncrono, distinguir aceito, executado, entregue e falhou segundo o que for observável. Registrar no inventário as operações exclusivas da plataforma e as etapas que dependem de consentimento, segredo ou autorização em outro serviço.

O aceite de 100% exige que todas as operações em escopo da versão tenham uma jornada de aceite com evidência, incluindo falha e recusa de acesso quando aplicável. A revisão de atualização inclui catálogo, alterações nas operações de telas existentes e integrações externas. A validação deve usar a mesma pergunta na interface e na ferramenta e conferir o estado final. Até existir o inventário por operação, contar telas classificadas serve apenas para organizar a entrega.

## Etapas de evolução

| Etapa | Entrega | Como verificar |
| --- | --- | --- |
| Orientar pelo produto | Buscar no catálogo de navegação e nas lições que acompanham a instalação. A busca cruza a tela do curso, o papel da sessão e os destinos apresentados pela interface. | Perguntar pelo Kanban como editar a duração de uma consulta. Comparar a resposta com o formulário de edição e abrir o atalho sugerido. |
| Diagnosticar a organização | Consultar a agenda, as conexões, os indicadores e o recurso indicado pelo nome. O diagnóstico por nome cobre agentes, follow-ups e automações. | Perguntar por um rascunho conhecido, por um nome ausente e por dois recursos homônimos. Conferir o estado real ou o pedido de esclarecimento. |
| Resolver por área | Na conversa, um gestor pode definir o responsável de um tipo de agendamento ativo convencional. A escolha usa a lista de pessoas da Agenda. A confirmação reutiliza a alteração auditada do cadastro e relê o responsável. | Testar cancelamento, troca de organização, revogação, duas escolhas para o mesmo tipo e falha na releitura. |
| Implantar uma empresa | Conectar a conversa de primeiro acesso às configurações cobertas pelas etapas anteriores. O funil já tem proposta revisável. A pessoa deve poder retomar os passos pendentes. | Começar em uma organização vazia, interromper a configuração, retomar e conferir cada resultado nas telas nativas. |

Para adicionar uma área, registre qual pergunta o manual responde, qual fonte comprova a situação da organização e qual operação nativa permite corrigi-la. Uma etapa de teste com um recurso fictício deve cobrir a pergunta, a resposta da ferramenta e o estado após reabrir a tela. Um diagnóstico indisponível precisa aparecer como indisponível também para quem fez a pergunta.

## Quando a instalação recebe uma atualização

Os editores de follow-up e automação enviam a versão carregada pelo canvas no cabeçalho `X-Draft-Version` ao salvar. O servidor verifica essa versão na escrita. No follow-up, uma recusa ao salvar interrompe a sequência de publicação. Na automação, o interruptor também confere a versão antes de ligar ou pausar a regra. Os clientes existentes da API podem continuar a usar PATCH sem o cabeçalho.

No Studio, o editor carrega a versão do espaço com o mapa. Ao salvar, a API compara a versão dentro da própria atualização, junto com a organização e o identificador. Uma aba desatualizada recebe um conflito e conserva o rascunho em tela para comparação. A auditoria da gravação registra as quantidades de tópicos e conexões. Os três editores conservam até 12 mensagens de contexto temporário, com até 2.000 caracteres cada. A leitura respeita o vencimento fixo de 24 horas e a rotina de retenção remove o histórico vencido. Esse vencimento afeta a conversa e preserva o recurso salvo.

Para repetir o aceite dos editores, peça no follow-up um gatilho manual, duas esperas fixas (30 minutos e dois dias) e um fim. Salve, reabra e passe o grafo gravado ao motor com relógio de teste. Confira os dois intervalos e o desfecho. Na automação, peça um filtro por etiqueta do contato seguido da ação de adicionar outra etiqueta. Reabra a regra pausada. Com dois contatos fictícios, confira no banco que só quem tem a primeira etiqueta recebeu a segunda. A prova pode usar uma transação revertida para manter o banco limpo. Esses casos exercitam o motor e a ação de etiqueta diretamente. O cron de distribuição e a entrega por canal têm jornadas próprias.

Na Agenda, a conversa consulta os horários pelo mesmo serviço usado pela tela, com o nome exato do tipo e um período com fuso. Nomes repetidos pedem esclarecimento. Se uma agenda externa estiver desatualizada ou cobrir só parte do período, a ferramenta sinaliza a incerteza e omite as vagas. A consulta da lista de espera retorna os totais de pessoas aguardando e com oferta quando o módulo está habilitado. Administradores também podem consultar a configuração e o último estado registrado dos avisos. Essas consultas usam a organização da sessão.

Uma exceção de data pode abrir uma vaga mesmo quando a pessoa ainda não publicou uma jornada semanal. Para repetir a prova, abra uma exceção de 30 minutos em um ambiente de teste, selecione o mesmo tipo na grade e pergunte ao assistente pelo mesmo período e fuso. A grade e a resposta devem apontar o mesmo início. Remova a exceção após conferir. Em Aviso de agendamento, compare a chave e o histórico com a resposta da conversa. A ausência de configuração significa que os avisos estão desligados. Se o provedor encerrar o turno após consultar as ferramentas da Agenda, a rota pode apresentar o resultado lido diretamente.

O servidor da nova versão monta o manual a partir do catálogo de navegação e dos JSON distribuídos em `curso/licoes`. Uma tela presente no catálogo pode ser localizada pela descrição. Uma aula vinculada à rota acrescenta os passos para os papéis habilitados. Um arquivo de aula inválido gera um aviso no log e as outras aulas continuam disponíveis. A integração é coberta por `lib/assistente-gerencial/atualizacao-do-manual.test.ts`.

Uma nova API precisa de integração explícita para que o assistente possa agir. A consulta geral da agenda oferece a escolha de responsável para até cinco tipos pendentes. A consulta por nome exato permite conferir um tipo específico. O servidor confere a organização e o papel da sessão, verifica o vínculo da pessoa escolhida e condiciona a gravação ao tipo continuar ativo, convencional e sem responsável. A resposta distingue gravação confirmada por releitura de gravação que ainda precisa ser conferida.

## Plano de entrega da IA do operador

A pessoa pode chegar pela tela onde trabalha ou começar por uma pergunta geral. O objetivo é levar cada pedido até um resultado que ela possa conferir, seja uma explicação, um diagnóstico, uma alteração ou uma etapa que cabe a ela concluir. O trabalho se concentra no assistente interno e nos componentes Noden. Mudanças no agente que conversa com clientes têm escopo próprio.

### Como uma conversa chega a um resultado

1. Interpretar o pedido com a tela, o recurso selecionado, os filtros, o período e o rascunho que o editor puder fornecer. Usar essas referências como pistas. O servidor resolve a organização, a identidade e o acesso ao recurso. Uma troca de aba, organização ou seleção exige conferir novamente o alvo antes da escrita.
2. Distinguir “me ensine”, “investigue” e “faça”. Uma pergunta sobre falha autoriza a investigação. Na orientação, usar a aula e os controles da versão instalada, indicar o caminho e explicar como reconhecer o resultado. Na investigação, consultar os registros permitidos, localizar o último fato verificável e dizer qual evidência falta para avançar.
3. Quando houver mais de um alvo possível ou uma decisão de negócio em aberto, fazer uma pergunta curta com as opções que a pessoa pode ver. Preservar o que ela já informou. Exemplo: se ela pediu uma tarefa para amanhã e já escolheu a oportunidade, esclarecer apenas o responsável quando isso for necessário.
4. Para agir, disponibilizar ao modelo as operações integradas para a sessão. Validar argumentos, recurso, papel, módulo e estado atual no servidor. Reaproveitar o serviço ou formulário nativo. Um pedido explícito e completo pode autorizar uma escrita interna simples conforme as regras da operação. Para publicar, ativar, enviar, cobrar ou aplicar em lote, apresentar o efeito e o alcance antes da confirmação prevista para aquela operação. A confirmação vale para o alvo e a versão apresentados.
5. Devolver o registro salvo ou o evento observado, com acesso à tela correspondente. Se a gravação tiver sido aceita e a verificação falhar, consultar o estado antes de repetir. Para processos assíncronos, guardar a referência de acompanhamento e distinguir fila, execução e recibo. Em uma tarefa de vários passos, registrar o último passo comprovado e a próxima dependência.
6. Manter o histórico curto dos editores e acrescentar um resumo durável das ações verificadas para retomada. Vincular ator, organização, operação, recurso, resultado, auditoria e próximo passo com a visibilidade do CRM. Um operador que perde acesso também perde acesso aos detalhes na conversa.

### Inventário de operações e evidências

Levantamento de 28/11/2026 no worktree do Noden, sobre `a03d26a23f` com alterações locais. A coluna de prova descreve o cenário observado. As provas dos editores e da Inbox vêm das rodadas anteriores.

| Operação | O que explica | O que consulta | O que executa | Prova disponível |
| --- | --- | --- | --- | --- |
| Seguir uma mensagem na Inbox | Em qual ponto o atendimento parou | Última entrada, execução, saída e recibo vinculados | Diagnóstico | Conversa fictícia com falha de envio e outra entrada com entrega registrada |
| Conferir uma conexão | Estado atual registrado do canal | Configuração permitida à administração | Diagnóstico | Teste de recusa de acesso e diagnóstico anterior da Inbox. Autenticação do canal segue na tela própria |
| Consultar o Radar | Risco do negócio ou demanda aberta sem próximo passo | Classificação nativa e contatos operacionais visíveis | Diagnóstico e atalho ao recurso | Tela e leitura no Supabase de teste. Banco incompatível também produziu erro visível |
| Preparar tarefa de retomada | Negócio ou demanda, prazo local e responsável | Alvo encontrado na consulta do turno | Preenche o formulário de tarefas | Formulário aberto com oportunidade e prazo corretos |
| Salvar tarefa de retomada | Resultado da releitura | Tarefa salva, consultada por ID | Criação nativa após revisão | Radar e operação comercial. No percurso comercial foram conferidos contato, negócio, responsável, prazo e auditoria |
| Consultar casos | Situação e última providência registrada | Fila ou caso selecionado, restrito às conversas operacionais visíveis | Diagnóstico | Fila vazia na instalação de teste. Caso encerrado coberto com registros simulados |
| Conferir ligação SIP | Direção, horário, duração e situação registrada | Última ligação vinculada ao contato | Diagnóstico | Indisponibilidade pela tela de teste e situação ocupada com registros simulados |
| Cadastrar contato | Dados necessários e nome já cadastrado | Contatos operacionais por nome e ficha ao salvar | Cadastro pelo formulário de contatos | Contato fictício criado. A primeira releitura falhou e o chat informou a pendência. A ficha abriu com nome e e-mail após atualizar o banco |
| Abrir negócio | Contato e funil de destino | Contato, funil ativo e negócio gravado | Criação pelo formulário do funil | Negócio fictício criado pela conversa e confirmado por releitura |
| Localizar oportunidade | Situação e ambiguidade do título | Título exato e funil opcional | Permite usar a oportunidade em uma tarefa | Negócio fictício localizado a partir de Tarefas e vinculado no formulário |
| Consultar minhas tarefas | Prazos e situação das tarefas abertas | Organização e responsável da sessão | Consulta | A gravação e a releitura de uma tarefa foram provadas. A listagem tem aceite em tela próprio pendente |
| Comparar períodos | Variação do volume de oportunidades criadas e sua situação atual | Contagens em duas janelas consecutivas de 7, 30 ou 90 dias | Consulta | Testes dos limites UTC. Comparação com relatório nativo em tela pendente |
| Consultar equipe | Quantidade de vínculos aceitos, sem aceite e revogados | Contagens da organização, sem dados pessoais | Consulta | Rota exercitada com contagens controladas e recusa de acesso. Aceite visual pendente |
| Retomar primeiro acesso | Passos registrados, pulados e próximo passo | Estado persistido do wizard e módulos da instalação | Consulta do progresso e proposta revisável de funil já disponível | Rota exercitada com implantação incompleta. Implantação completa e retomada sem duplicações pendentes |
| Editar e salvar follow-up | Sequência e diferença entre salvar e publicar | Rascunho aberto e sua versão | Alterações no editor e gravação nativa | Fluxo fictício reaberto e percorrido pelo motor com esperas de 30 minutos e dois dias |
| Editar e salvar automação | Gatilho, condição e ações | Regra aberta e sua versão | Alteração, gravação e ativação pela interface | Regra reaberta pausada. Somente o contato que cumpria a condição recebeu a etiqueta na prova de motor |
| Salvar mapa do Studio | Blocos e relações visuais | Mapa e versão do espaço habilitado | Alterações no mapa e gravação | Dois blocos e uma ligação reabertos. Conflito de versões entre abas preservou a edição |
| Consultar Agenda e definir responsável | Disponibilidade, fila, avisos e responsável do tipo | Serviços nativos de agenda | Gestor escolhe e confirma responsável no cadastro | Rotas e componente têm testes. Repetir a prova completa pela tela na instalação usada pelo operador |

O Supabase de teste recebeu as migrações oficiais 9354, 9360 e 9414 para os campos de contatos e negócios usados pelas telas nativas. A instalação usada para a prova manual fica em `localhost:3011`. A suíte Playwright oficial exige um Supabase local dedicado e `.env.e2e`. O levantamento de cobertura de menus é independente das provas por operação.

### Perguntas de aceite em localhost

| Ordem | Pergunta de aceite | Integração e prova esperada |
| --- | --- | --- |
| 1. Radar | “Quais demandas estão sem próximo passo? Por que esta apareceu aqui?” | Consultar os dados que alimentam a lista do Radar em `/api/v1/leads/at-risk`, aplicando o acesso do operador. Distinguir risco, responsável e ausência de próximo passo conforme o registro. Comparar a resposta com a mesma lista e abrir a demanda correta. |
| 2. Radar e tarefas | “Prepare uma tarefa para eu retomar esta oportunidade amanhã.” | Reaproveitar a proposta de tarefa e o formulário nativo. Verificar quais vínculos o formulário realmente aceita e integrar o que faltar. Resolver a data no fuso da operação. Cancelar deve preservar o estado. Ao salvar, reabrir a tarefa e conferir vínculo, responsável e data. Só declarar o risco resolvido se a releitura do Radar confirmar essa transição. |
| 3. Casos | “O que está pendente neste caso e qual foi a última providência?” | Usar lista e detalhe de casos com as mesmas restrições da tela. Distinguir atividade interna, resposta ao cliente e encerramento. Provar o diagnóstico com casos abertos e encerrados. Integrar cada escrita escolhida em entrega própria. |
| 4. Conexões e Inbox | “O canal está conectado agora? O que aconteceu com esta mensagem?” | Combinar a leitura de conexão já disponível com o rastreio da conversa selecionada. A conexão atual e o recibo histórico respondem a perguntas diferentes. Testar envio falho, entrega comprovada e ausência de recibo. Se o próximo passo exigir autenticação externa, encaminhar ao fluxo nativo e reler o estado depois. |
| 5. Telefonia | “O que ficou registrado sobre a última ligação deste contato?” | Conferir primeiro as fontes da tela de chamadas e do histórico de voz, os vínculos e os papéis. Responder com destino autorizado, horário e desfecho que a fonte sustentar. Se faltarem vínculo ou evento, explicitar a lacuna. Voz como interface do assistente e transcrição entram após validar o uso por texto. |

Em paralelo ao aceite da etapa 3, fechar as pendências já identificadas na Agenda e na Inbox em Supabase local compatível com o baseline. Repetir a gravação e releitura do responsável na Agenda e o carregamento nativo da conversa na Inbox. Reexecutar os percursos já comprovados dos editores quando uma mudança afetar o comportamento compartilhado.

### Como medir a expansão

Manter uma linha por operação da versão instalada com a pergunta real, tela ou recurso, papel, módulo, fonte de leitura, operação nativa, efeito e referência da prova. Usar quatro campos independentes: **explica**, **consulta**, **executa** e **comprovada**. Registrar “não se aplica” com motivo para consultas puras e atos que dependam da pessoa em outro serviço. A evidência identifica a modalidade provada, a revisão do código, o cenário e o estado final. Preparar uma tarefa e salvar uma tarefa ocupam linhas diferentes.

A primeira entrega do inventário cobre as capacidades já usadas nos editores, na Agenda e na Inbox, além das operações selecionadas para o Radar. Ampliar a matriz junto de cada área. Após atualizar a base, revisar as diferenças no catálogo, nos formulários, rotas e ferramentas e repetir os percursos afetados. Calcular cobertura usando o total de operações inventariadas e divulgar as áreas cujo inventário ainda está aberto.

Para aprovar uma operação, aplicar a mesma pergunta pela conversa e diretamente à ferramenta no ambiente de teste, depois conferir a tela ou o motor. Incluir os casos que mudam a decisão: nomes repetidos, ausência de dados, papel insuficiente, outra organização, alteração concorrente, cancelamento ou falha parcial. Para alterações, conferir também a auditoria e a repetição do pedido. A implantação por conversa pode reunir as operações aprovadas quando conseguir interromper e retomar sem duplicar recursos.

Após atendimento e canais, a sequência é operação comercial, configuração da IA, análise, organização e integrações e primeiro acesso, com as jornadas da tabela principal. O primeiro teste que cruza essas áreas será configurar uma empresa de teste, interromper a implantação no ponto que exige intervenção humana e voltar à mesma conversa para conferir o que foi concluído e executar o que restou.

## Proposta de entregas para revisão

Cada linha descreve a mudança avaliável e o percurso para aceitá-la. As fatias funcionais se apoiam somente na base que já tiver entrado na principal.

| Entrega | Prova de aceite em tela |
| --- | --- |
| Base de execução e observação | Usar um ponto de IA já existente e conferir a mesma escolha de provedor e o registro do uso. Verificar retenção, auditoria e limites em testes de servidor. |
| Visual manual de follow-up e automação, proposto para todos | Em uma empresa com IA desligada, organizar o desenho, trocar o estilo das conexões e editar uma etapa. Salvar e reabrir pelo fluxo nativo. A adoção geral do visual fica para decisão do mantenedor. |
| Módulo e conversa geral | Com o pacote instalado, uma empresa nova começa sem a conversa. Ligar pela tela, pedir uma tarefa, revisar, salvar e reler. Conferir o custo em IA › Provedores. Outra empresa continua desligada. |
| Painéis nos dois editores | Comparar o mesmo canvas com e sem IA. Com a chave ligada, pedir uma alteração, revisar e salvar. Conferir execução do follow-up e condição da automação no motor de teste. |
| Studio e espaços persistentes | Criar, salvar e reabrir um mapa. Testar edição concorrente, desligar a empresa e verificar a recusa de acesso. Ao reativar, reabrir o mesmo mapa. |
| Ajuda no primeiro acesso | Abrir o funil com a chave desligada e percorrer o formulário nativo. Com a chave ligada, pedir uma proposta e revisar no mesmo formulário antes de confirmar. |

O assistente soma até oito solicitações por pessoa e empresa em um minuto. Cada editor mantém seu teto mais baixo de quatro. O motor também verifica o orçamento mensal configurado pela organização. Propomos medir uso concorrente e custo observado antes de definir outro teto por empresa. O painel soma o custo conhecido das três finalidades do operador nos últimos 30 dias e conta chamadas sem preço separadamente. Uma chamada ao modelo e uma conversa inteira são unidades diferentes.
