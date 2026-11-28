# IA interna para quem opera o CRM

Rafael, desenvolvemos o Noden Workspace sobre o DeskcommCRM. A ideia surgiu nos editores de follow-up e automação. Quando o operador pergunta “por que isso não funcionou?”, ele precisa que a IA consulte o registro da empresa e mostre onde a execução parou. Quando pede uma alteração, precisa saber qual registro vai mudar e conseguir conferir o que foi salvo.

**Nossa sugestão é oferecer a IA como um módulo para baixar e instalar à parte.** Quem administra a instalação decide se quer o recurso e quais empresas podem usá-lo. Quem instala o CRM básico continua com a experiência habitual. O Studio desta contribuição já tem ativação opcional. A conversa geral e os painéis dos editores ainda estão integrados ao aplicativo. O empacotamento do conjunto para download é uma proposta para avaliação.

A referência técnica mais próxima no projeto é a [Spec 33 de módulos conectados](../../docs/specs/33-spec-modulo-conectado.md). Ela prevê um serviço separado, consentimento da organização por área e acesso limitado pelo papel da pessoa. Para distribuir o conjunto assim, precisamos validar quais consultas e escritas já passam por esse contrato e definir como encaixar os painéis nos editores. O [registro de idiomas](../../lib/i18n/registro.ts) classifica o inglês como tradução em construção nesta revisão.

## O que dá para experimentar

| Onde | O que o operador pode pedir | O que acontece |
| --- | --- | --- |
| Follow-ups | “Monte um fluxo com espera de 30 minutos e outra de dois dias.” | A IA monta o rascunho aberto. A pessoa revisa as etapas, salva e pode publicar. Uma versão antiga é recusada se outra aba já salvou alterações. |
| Automações | “Ao receber a etiqueta de entrada, marque esse contato com a etiqueta de retorno.” | A IA prepara gatilho, condição e ação. O operador revisa, salva e decide quando ativar. |
| Studio | “Crie dois blocos e conecte os dois.” | A IA altera o mapa visual, que pode ser salvo e reaberto. As automações continuam no motor próprio do CRM. |
| Inbox, Radar, casos e telefonia | “Por que essa conversa ficou sem resposta?” ou “Qual foi a última providência?” | O assistente consulta registros permitidos. Na Inbox segue entrada, execução, saída e recibo. Cada fonte tem seu próprio limite de evidência. |
| Contatos, funis e tarefas | “Prepare meu retorno para amanhã às 10h e vincule ao negócio.” | A IA localiza o negócio, abre o formulário com o vínculo e o prazo, e o operador salva. A conversa relê a tarefa criada. Também há preparação de cadastro de contato e de negócio. |
| Agenda, indicadores e primeiro acesso | “Que horários existem?”, “Como mudou o volume de oportunidades?” ou “Qual passo da implantação falta?” | Consulta a área correspondente. Na Agenda há escolha revisável de responsável. No primeiro acesso já há proposta revisável de funil. |

## Telas do teste

Pedido feito na tela de Tarefas com um contato e um negócio fictícios. Depois de salvar, a conversa confirmou a releitura. No banco, conferimos contato, negócio, responsável, prazo e evento de auditoria.

![Tarefa vinculada a um negócio fictício e conferida depois de salvar](tarefa-comercial.jpg)

Outro pedido partiu do Radar. A confirmação abaixo é da tarefa avulsa. Naquele momento, o Radar exibia uma falha de leitura por uma coluna ausente no banco de teste. Após aplicar a migração oficial, repetimos a jornada com uma oportunidade vinculada.

![Confirmação de uma tarefa de teste enquanto a tela do Radar indicava falha de leitura](tarefa-conferida.jpg)

## Alcance das provas

- No ambiente de desenvolvimento, 293 testes focados passaram em 43 arquivos. Após o ajuste final nas instruções da IA, os 34 testes da rota passaram novamente. TypeScript e lint focado também passaram nessa rodada.
- O follow-up salvo foi reaberto e percorrido pelo motor com relógio de teste. Na automação, usamos dois contatos fictícios e apenas quem tinha a etiqueta de entrada recebeu a de saída. No Studio, reabrimos o mapa e verificamos o conflito de versão entre abas.
- Na Inbox usamos registros controlados de falha e de entrega. Casos e telefonia incluem cenários simulados. A suíte Playwright oficial completa, a implantação inteira por conversa e a distribuição separada do módulo continuam pendentes.
- A conversa geral está disponível para gestor ou papel superior. As leituras usam a organização e o acesso da sessão. O agente que atende clientes preserva seu comportamento.

O [inventário de operações](../../docs/architecture/assistente-do-crm.md#inventário-de-operações-e-evidências) detalha o que cada área explica, consulta e executa, junto com a prova disponível.
