# Autonomia da IA do operador

A conversa usa as permissões da pessoa e a configuração de IA da empresa. O catálogo em `lib/assistente-gerencial/catalogo/operacoes-revisaveis.ts` separa ações de negócio de ferramentas de preparação. Uma ação cadastrada pode estar indisponível por permissão, módulo, situação do registro ou dependência externa.

## Caminho da decisão

1. A rota `app/api/v1/assistente-gerencial/conversa/route.ts` oferece consultas e ferramentas conforme o modo. Orientação e consulta não confirmam planos.
2. A IA identifica os alvos a partir do pedido e dos dados visíveis. Se faltar um dado ou houver ambiguidade, a pessoa precisa resolvê-la. Um pedido pontual com vários efeitos usa o plano composto. Uma regra para o futuro requer uma automação e uma prova de disparo.
3. A interface mostra os valores em revisão. O servidor confere identidade, empresa, validade, permissões e estado antes do efeito. A autorização se aplica ao passo apresentado.
4. A execução delega aos serviços do produto. A releitura confere o efeito e o comprovante correspondente à operação. Em caso de atraso, `lib/assistente-gerencial/recibo-do-operador.ts` tenta reler apenas o comprovante. Se faltar prova, o operador deve consultar o registro antes de repetir.

## Limites e prova

| Área | Regra de execução | Evidência a conferir |
| --- | --- | --- |
| Contato | O e-mail ou o telefone precisam constar no pedido. Um alvo de cada vez para esses campos. | Valor novo, revisão do registro e ausência de alteração nos demais contatos. |
| Negócio | Resolver o cartão e o responsável. Ao substituir um vendedor, conferir o titular anterior no momento da gravação. | Cartão certo, etapa ou titular solicitado e demais cartões preservados. |
| Funil | Criar ou renomear etapa aberta. Para arquivar, exigir etapa vazia e outra etapa aberta. | Ler o funil de novo, conferir estado e auditoria. |
| Agente | Teste em simulação. Publicação e retorno a uma versão anterior exigem administração e revisão própria. | Versão, conteúdo, vínculo publicado e estado de pausa. |
| Agenda | Uma mudança de horário exige grade válida do responsável e disponibilidade. | Data, hora, fuso, duração e um único compromisso. |

Os serviços de etapas e de versões são compartilhados com as operações nativas. A conversa não recebe credencial MCP nem permissão geral. Para reproduzir uma prova em par, usar os mesmos alvos fictícios, com estado inicial restaurado, comparar resultados e anotar se a execução passou pelo transporte MCP.

## Revisão do sistema

- **Entrada e próximo passo**. Uma pergunta pode terminar em orientação, esclarecimento ou revisão. O plano mostra o que falta confirmar.
- **Responsabilidade e limites**. A empresa, a pessoa e o estado revisado delimitam a mudança. O suporte em leitura não pode escrever. O agente de atendimento mantém seu próprio ciclo de execução.
- **Conflitos e recuperação**. Uma revisão antiga exige nova leitura. Na retomada, conferir o progresso já salvo e o registro da operação antes de criar outra ação.
- **Observação**. Conferir auditoria, recibo e estado final sem copiar credenciais ou dados pessoais para os registros de teste. Exercitar os casos de recusa em `lib/assistente-gerencial/catalogo/mudancas.test.ts` e de atraso em `lib/assistente-gerencial/recibo-do-operador.test.ts`.

## Pedidos com vários públicos

O operador pode descrever tratamentos diferentes para grupos distintos. A ferramenta `preparar_objetivo` recebe a lista em `grupos_comerciais`. A seleção, o fuso, a correspondência dos contatos e a permissão de cada operação são conferidos antes de devolver as revisões. Cada grupo preserva os próprios índices de cartão e os próprios recibos. Se um contato aparecer em dois grupos, a pessoa precisa reunir as instruções. O limite continua em oito revisões de até doze passos cada.

- **Vínculo**. O passo `usar_negocio` procura um único cartão aberto do contato no funil. Se o cartão faltar, a revisão é recusada. Um pedido de criação ou movimentação usa a operação específica.
- **Destino da tarefa**. `responsavel` identifica uma pessoa da equipe pelo nome. `para_vendedor` resolve o dono do cartão para cada contato. Sem os dois, a tarefa fica com o operador. A revisão mostra o destinatário e a referência ao cartão.
- **Confirmação**. A rota de planos confere o estado da empresa, a equipe, o vínculo e os recibos anteriores. A criação usa a rota de tarefas e uma chave que inclui o responsável. O servidor relê a tarefa por empresa, autor, contato, destinatário e cartão e confere prazo e título.
- **Interrupção**. Uma troca de vendedor ou uma revisão adulterada interrompe a execução. Uma confirmação anterior permanece gravada. A pessoa pode consultar o que ocorreu no painel de revisão e pedir um plano atualizado. Grupos independentes podem ser confirmados em outra ordem.
- **Cobertura**. `catalogo/fichas-do-plano.test.ts` cobre o pedido, a revisão e a gravação com dependências simuladas. A separação de grupos verifica o que o modelo submeteu. A interpretação de cada frase da pessoa ainda requer conferência na revisão. Uma tarefa pontual e uma automação para eventos futuros seguem caminhos próprios.

## Conferência do pedido e dos resultados

**Destino**. Extensão do assistente opcional. A entrada continua na janela da empresa. Com o módulo desligado a conversa recusa a chamada antes de consultar o modelo. A execução nativa, os editores e o agente que atende clientes mantêm seus próprios contratos.

1. Ao receber uma proposta nova na conversa, `app/api/v1/assistente-gerencial/conversa/route.ts` pede uma segunda leitura a `lib/assistente-gerencial/conferir-pedido.ts`. O modelo da empresa compara a conversa, o escopo atual e os próximos resultados previstos com um resumo das ações efetivamente preparadas. Essa leitura ocorre sem ferramentas. O resumo omite assinaturas, identificadores internos e conteúdo das consultas. Nomes de registros só são repetidos se a pessoa já os forneceu. A conversa original e as descrições das partes seguem as regras do assistente.
2. Uma omissão ou divergência devolve o pedido à interpretação, com novas consultas e ferramentas. A tentativa extra é compartilhada com a reorganização de revisões incompatíveis. Uma decisão pendente ou parecer inválido impede a oferta da revisão. Essa conferência tem custo de IA. Perguntas sem proposta, orientação e reabertura de revisão não passam por ela.
3. Em pedidos com vários grupos, `revisoes_do_pedido` liga os identificadores das revisões na assinatura. Cada grupo mantém sua própria confirmação e seus recibos. O progresso continua no armazenamento existente por empresa e pessoa. Antes da primeira confirmação de cada revisão, seu conteúdo fica na janela. Fechar a sessão pode exigir pedir de novo o que ainda não começou.
4. A rota de plano retorna `meta.saldo` ao terminar os passos de uma revisão. `conferirResultado` em `lib/assistente-gerencial/progresso-do-plano.ts` confere os recibos da revisão atual, busca os demais grupos ou percorre as partes anteriores e relê os efeitos. Ao reabrir um resultado salvo o servidor recalcula o saldo. O registro de um passo confirmado continua em `assistant.plan_step_verified` e na auditoria da operação nativa.
5. A janela mostra a revisão pendente ou prepara a próxima parte quando a pessoa permitiu. Toda proposta nova passa por nova revisão. Um aviso interrompe a execução em série. Mudança, cancelamento, resultado incerto ou indisponibilidade de uma revisão anterior pedem conferência. Uma falha ao reler outro grupo preserva o recibo que acabou de ser gravado.

| Saldo | O que a pessoa vê |
| --- | --- |
| `pendente` | Ainda falta revisar outro grupo. |
| `proxima` | Há outra parte da jornada para preparar. |
| `rever` | Conferir os registros antes de prosseguir, preservando os passos gravados. |
| `conferido` | Os passos propostos têm resultados conferidos. |

A segunda leitura depende da interpretação do modelo e dos campos disponíveis no resumo. Os recibos demonstram o resultado da ação solicitada, como guardar uma regra pausada. O disparo futuro da regra e a entrega no canal exigem evidência própria. As provas permanentes estão nos testes de conferência do pedido, conversa, progresso e revisão do plano.

## Etapa 18 — alterações independentes e diagnósticos

| Pedido do operador | O que a conversa explica e consulta | O que pode mudar | Prova |
| --- | --- | --- | --- |
| Ajustar um negócio | Consulta a ficha visível, título, moeda, valor único, previsão e vendedor pelo negócio e contato. | Título, valor único e data prevista em cartão aberto sem agente dono. Preserva a atribuição e a etapa. Recusa mudar valor calculado por vendas. | Edição de valor e data, controle do vendedor e do estágio, releitura e recibo. |
| Pausar ou voltar a captar | Lista entradas e informa o efeito imediato da pausa ou reativação e a autorização de IA. | Muda o estado de uma entrada existente, com nome único, referência da consulta e versão conferida na escrita. | Reativação, repetição bloqueada, revisão vencida por edição concorrente e nova pausa. Sem tráfego externo. |
| Avaliar a conversão | Consulta o relatório nativo do período. Mostra quantos negócios criados no intervalo estão ganhos e distingue a passagem entre etapas. | Somente leitura. Sem taxa quando não há amostra ou a leitura de criados foi truncada. | Compara com a ferramenta de relatório do MCP no mesmo funil sintético. |
| Comparar versões de um agente | O administrador verifica pausa, versão publicada, versão consultada e diferenças em dez aspectos de configuração. | Somente leitura. Textos de instruções, chaves e IDs internos ficam fora da resposta da ferramenta. | Agente fictício pausado com diferença nas instruções entre a versão publicada e o rascunho. |

A conversa prepara até oito ajustes independentes por chamada de `revisar_operacao`. Para cada alvo o servidor monta uma revisão própria. Uma alteração que dependa do efeito da anterior continua na jornada sequencial. O catálogo restringe operações por papel, tela e recursos disponíveis. O servidor relê os alvos antes da gravação e confere o resultado e o registro de auditoria após cada confirmação. Uma intervenção concorrente invalida a versão revista. Se o pedido exigir efeitos ainda sem integração, o assistente deve explicar o limite.

Os contratos e as verificações ficam em `catalogo/operacao-revisada-schema.ts`, `catalogo/operacao-revisada.ts`, `catalogo/gestao-da-empresa.ts` e `catalogo/versao-do-agente.ts`, sob `lib/assistente-gerencial`. Testes permanentes cobrem referência temporária, duplicidade, suporte somente leitura, divergência de moeda, venda registrada, zero, permissão, recibos, truncamento, limites e projeção de versões.

## Etapa 19 — atendimento, conexões e diagnóstico

| Pedido | O que a IA explica e consulta | O que exige revisão e confirmação | Prova |
| --- | --- | --- | --- |
| Resposta rápida | Distingue respostas pessoais das compartilhadas. Lista títulos e consulta texto por título e público. | Criar uma resposta de texto com título, atalho opcional e visibilidade na barra. Alterar o texto ou a visibilidade preservando atalho e público. | Criação pessoal e compartilhada. Edição, repetição e conflito de versão com banco de teste. |
| Aviso enviado pelo aparelho | Confere se o exemplo informado corresponde a uma exceção de pausa. A regra também vale para uma pessoa que digite o trecho. | Uma pessoa administradora inclui ou remove um trecho por conexão. O servidor relê a configuração e grava com a versão revisada. | Inclusão e remoção com canal fictício desligado. O comparador usado na ingestão confere o aviso, a fala comum e a exceção anterior. |
| Falha em conversa individual | Uma pessoa administradora consulta até cinco turnos recentes na Inbox. São informados estado, códigos, ferramentas e quantidade de envios. | Somente leitura. Os turnos não comprovam entrega nem isoladamente o vínculo com uma entrada. | Registro sintético de ferramenta bloqueada, restrição por empresa e conversa, exclusão de prévias e dados livres de erro. |
| Amigo | Explica a reserva da agenda geral e da lista de aniversariantes à gestão humana. | Nenhuma dessas leituras é feita pela IA. A consulta autorizada de paciente vinculado segue o fluxo existente. | Testes de recusa sem acesso a pacientes reais. |

O assistente opcional usa as consultas de atendimento e a ferramenta de revisão já oferecidas na conversa. Os contratos de revisão estão em `lib/assistente-gerencial/catalogo/atendimento-revisado-schema.ts`. O catálogo valida os destinos, a sessão e as permissões. A janela mostra o alvo e o efeito. A confirmação passa por `atendimento-revisado.ts` e, para conexões, por `avisos-do-aparelho.ts`. As rotas de respostas rápidas continuam disponíveis sem o assistente. Somente uma requisição construída internamente associa a versão e o identificador da revisão à gravação. A lista de avisos usa o esquema nativo, o comparador da ingestão e a versão da sessão, pois a operação de substituição integral não recebe a versão aprovada.

O recibo exige o mesmo usuário, empresa, operação, recurso e ação na auditoria. Uma mudança concorrente pede nova leitura. A confirmação de uma resposta não envia a mensagem e a de uma exceção não ativa o canal. Os efeitos aparecem em Respostas rápidas ou Conexões. O diagnóstico em `turnos-da-conversa.ts` usa a conversa individual já autorizada e não altera o agente que atende clientes.

## Etapa 20 — Captação e funil de vendas

**Destino**. O assistente opcional usa o serviço de entradas do núcleo. A tela e o MCP mantêm os contratos anteriores. A entrada criada pela conversa nasce pausada, com atendimento por IA desligado. A ativação é uma decisão separada.

| Pedido | Consulta | Operação após confirmação | Conferência |
| --- | --- | --- | --- |
| Onde caem os contatos desta entrada? | Nome exato, estado da entrada, funil e etapa, inclusive indicação de arquivamento. | Somente leitura. | Empresa e acesso às duas telas. A consulta não devolve endereço nem credenciais. |
| Crie uma entrada para esta etapa | Confere se o nome está livre, identifica funil ativo e etapa em uso. | Cria uma entrada pausada com identificador da revisão. | Confere nome, estado, autorização da IA, destino e recibo de criação. |
| Corrija o destino | Compara a versão consultada com a atual. | Troca apenas o funil e a etapa de uma entrada de captação pausada. | Preserva o estado e a autorização. Confere o destino e o recibo de atualização. |

A janela mostra a revisão. Em `lib/assistente-gerencial/catalogo/captacao-do-operador.ts` a consulta usa a sessão, as permissões e a organização da pessoa. A execução passa por `operacao-revisada.ts` e por `lib/operacao/entradas-automaticas.ts`. O serviço revalida o vínculo da etapa ao funil da organização. A atualização condiciona a escrita à versão aprovada e ao estado pausado. O resultado pode ser conferido em Entradas e no funil. A configuração só afeta futuras captações após ativação. Não movimenta cartões existentes, cadastra segredos ou publica formulários externos.

O identificador assinado impede repetir o mesmo cadastro. O nome é conferido de novo antes da gravação. Duas revisões diferentes e simultâneas não têm garantia de unicidade por nome no banco. Se houver homônimos, o assistente interrompe a seleção. Os testes de regressão ficam em `lib/assistente-gerencial/catalogo/operacao-revisada.test.ts`.

## Etapa 21 — Uma tarefa a cada negócio novo de uma entrada

**Destino**. Extensão do assistente opcional. A pessoa pede uma rotina pela janela. O servidor resolve a entrada e o funil da empresa. A IA pode incluir uma etiqueta do contato e indicar o vendedor do negócio ou uma pessoa da equipe. O assistente não altera o proprietário do negócio.

| Pedido | Consulta e orientação | Execução e conferência |
| --- | --- | --- |
| Criar uma regra para uma origem | A entrada deve ser de captação e pertencer ao funil. O servidor identifica uma única pessoa ativa se o pedido especificar um nome. | A revisão da rotina salva a regra pausada pela rota de automações. A releitura confere a origem, o funil, a ação, o destinatário e o prazo. |
| Ensaiar a regra | O avaliador nativo simula a entrada certa, entrada diferente, ausência de origem, outro funil e ausência da etiqueta. | Não há criação de tarefa no ensaio. O resultado informa se a entrada está ativa. |
| Ativar ou pausar | A proposta exige o perfil exato de regra com uma única tarefa. A tela mostra o gatilho, a entrada, o funil, o prazo, o responsável e a etiqueta exigida. | Ativar exige nova confirmação com comparação da versão e releitura. A ativação não liga a entrada nem processa a fila. |
| Verificar uma tarefa | O histórico parte do evento de criação do negócio. O acesso ao contato, cartão, execuções e tarefas limita a consulta. | A comprovação liga evento, cartão, contato, execução e tarefa pelo recibo. Compara o responsável atual com o do recibo. |

A implementação em `lib/assistente-gerencial/catalogo/tarefa-da-entrada.ts` integra a preparação de rotinas, o ensaio e a revisão de ativação. A regra usa `lead.created`, a origem em `trigger_config.webhook_source_id`, o filtro de funil e a ação nativa de tarefa. O motor lê a origem dos metadados do negócio. A mudança de etapa continua com seu próprio gatilho. Sem vendedor, o motor registra que pulou uma tarefa destinada ao vendedor. Uma tarefa para pessoa fixa independe do dono do negócio.

Para ativar, o servidor compara a origem dos negócios pendentes da organização com a entrada revisada. Considera apenas eventos da entidade aceita pelo motor, ignorando a cópia legada do banco. Lê no máximo cem eventos e recusa ativar se a leitura for incompleta ou um evento não identificar o negócio. Consulta com acesso administrativo apenas após os controles da empresa e do operador. Nenhum conteúdo da fila vai para o modelo. A consulta é uma verificação anterior à escrita, sem travar a chegada de novos eventos.

O fechamento do ciclo cabe ao motor de automações e à fila do CRM. Na etapa 21 a fila evitava reprocessar eventos consumidos, mas duas chamadas diretas ainda podiam criar duas tarefas. A etapa 22 protege a criação durante essa janela.

## Etapa 22 — Recuperar um pedido interrompido

**Destino.** A recuperação é parte do assistente opcional. A proteção contra tarefas duplicadas pertence à operação de automação compartilhada. A fila executa a mesma regra independentemente de quem a criou.

| Entrada | Prova e efeito | Quando não há prova |
| --- | --- | --- |
| Revisões salvas → Retomar revisão | O servidor valida a assinatura, empresa, pessoa e permissões. Em uma revisão válida e inalterada no estado `checking`, tenta conferir apenas o passo interrompido de negócio, tarefa ou rascunho. | A consulta não executa a ação. Falta de confirmação mantém a pendência. Mudança de condições ou de acesso pode impedir a abertura. Revisão expirada pede renovação. |
| Cadastro → mudança de etapa → tarefa | A releitura de negócio verifica o vínculo e o destino. A tarefa exige recibo da rota e conferência do registro. A atualização do progresso compara a assinatura e o estado. | A mesma confirmação em outra aba não pode executar o próximo passo. A pessoa decide quando seguir. O saldo do pedido ainda leva em conta outros grupos pendentes. |
| Fila → criação avulsa de tarefa | A empresa, o evento, a regra e a posição da ação formam um UUID estável. A chave primária impede a segunda inclusão concorrente. O perdedor relê empresa, negócio, contato, responsável e título antes de aceitar a tarefa. | Se os vínculos divergirem, a execução indica falha. A recuperação não repete aviso, auditoria de criação ou atividade. Não recompõe um aviso perdido. |
| Conversa → diagnóstico por contato | A ferramenta de diagnóstico também lê o evento de criação de negócio. Confere o contato, a regra, o evento e a tarefa do recibo. Distingue o responsável fixo do dono atual. | Resultado ambíguo não oferece reposição. A correção de vendedor continua específica para a mudança de etapa. |

**Rastreabilidade.** A janela usa `app/api/v1/assistente-gerencial/revisoes/route.ts` e `lib/assistente-gerencial/progresso-do-plano.ts`. O evento de auditoria `assistant.plan_step_verified` indica quando a confirmação veio de consulta. O registro de automação indica `recuperada` quando reutilizou uma tarefa. Em Tarefas e no histórico do negócio, o operador pode conferir a tarefa e sua atividade. Os testes de progresso, diagnóstico e criação cobrem perda de resposta, cancelamento, ausência de prova e repetição.

**Limites.** A identidade vale para a criação avulsa com índice da ação no motor e enquanto existir a linha da tarefa. Não alcança tarefas antigas com ID aleatório, anexos em pendências, eventos diferentes ou mensagens externas. Trocar o título da tarefa salva ou reatribuí-la pode impedir a confirmação. Não há garantia de execução única de todos os efeitos secundários de uma regra.

## Etapa 23 — Autonomia por operação

A conversa do assistente opcional oferece as operações de `lib/assistente-gerencial/catalogo/operacoes-revisaveis.ts` conforme a identidade da sessão, as telas disponíveis e o papel na empresa. O catálogo informa como preparar a revisão. A execução mantém as permissões da operação nativa e a trilha de auditoria. O agente de atendimento não participa da decisão.

| Pedido | Preparação | Verificação |
| --- | --- | --- |
| Corrigir campos de uma pessoa e continuar o trabalho comercial | Um grupo por público, com um passo por campo. Para e-mail e telefone há restrições de identificação e de origem do valor. | A chave de repetição combina ficha e campo. A ausência de campo significa nome de preferência. Dois valores para o mesmo campo exigem revisão. |
| Criar uma rotina por entrada de contatos | `propor_rotina` exige a entrada, o funil e a visibilidade de tarefas para essa operação no catálogo. | Começa pausada. A ativação ou pausa de regra compatível segue revisão própria por `propor_plano`. |
| Alterar instruções de um agente | `preparar_agente` exige administrador. Acrescenta ou substitui no rascunho existente. | O servidor confere a revisão e relê a instrução. Publicar é uma operação separada. |

A segunda leitura distingue o campo padrão, a edição e o teste de rascunho. Para regras de tarefa ela recebe os filtros de entrada ou etapa e a etiqueta quando citados pelo usuário. Omite o conteúdo privado do rascunho. O parecer não concede permissão de escrita.

**Manutenção.** O teste `contratos-do-operador.test.ts` cruza telas, métodos de rota e papel mínimo das referências MCP. O teste da conversa confere a presença dos preparadores e sua ausência no modo de orientação. A associação com uma ferramenta indica o efeito relacionado. A cobertura de parâmetros, o uso pelo modelo e o resultado persistido exigem provas próprias. A confirmação continua individual. Uma falha posterior preserva os passos concluídos e a revisão salva.

## Etapa 24 — Gestão e análise na conversa

Destino no assistente opcional. O formulário de metas continua independente. Sua ação aceita uma pré-condição opcional para impedir a substituição de uma meta diferente daquela mostrada ao operador.

| Pergunta ou pedido | Dados e permissão | O que a pessoa vê e o que muda |
| --- | --- | --- |
| Quanto falta para a meta do mês? | A ferramenta consultar_gestao_da_empresa usa a janela civil da organização e lerMetasDoMes do Desempenho. Exige acesso a indicadores. O recorte por funil exige também a tela do funil. | A resposta traz mês, indicador, realizado e saldo. Quantidade e valor permanecem separados. Não soma metas de pessoas com a da empresa. Sem meta ou com valores incompletos evita calcular um saldo fictício. |
| Defina ou corrija a meta deste funil | revisar_meta_mensal seleciona empresa ou funil ativo pelo nome, um mês e um indicador. Gestor com as telas da meta e do Desempenho. Valor na moeda da empresa em centavos no armazenamento. | ResumoDoCatalogo mostra a transição antes da confirmação. A ação definirMetaMensal resolve sessão, organização, papel, suporte e MFA. Ela mantém a auditoria crm_meta.created ou crm_meta.updated e atualiza as telas de metas e indicadores. A confirmação relê o resultado. |
| Por que não vejo este módulo? | Consulta administrativa de Módulos desta empresa. Usa as mesmas capacidades de tabela e a condição da Hotelaria da tela. | A resposta distingue ligado, desligado na empresa e indisponível ou sem leitura. O diagnóstico não altera a disponibilidade de uma empresa. |

A identificação combina mês, indicador e escopo. A revisão assinada exige a mesma empresa, pessoa, alvo e versão anterior. Se outra aba criar a meta antes da confirmação, o índice único e a pré-condição impedem corrigir a nova linha sem revisão. Ao detectar conflito, o operador deve conferir o valor atual antes de propor nova alteração. A conversa cobre metas da empresa e por funil. Metas individuais continuam no formulário nativo. A leitura de módulos não substitui o painel da instalação.

## Retomada de revisões independentes

A conversa opcional é o ponto de entrada. O pedido pode atravessar Metas, Entradas de contatos, Respostas rápidas, Funis e Tarefas. O operador escolhe se quer apenas entender ou revisar alterações. Uma orientação termina sem plano executável.

| Situação | Decisão do servidor | Retorno para o operador |
| --- | --- | --- |
| Ações independentes sobre recursos existentes | preparar_objetivo aceita metas e operações junto aos blocos comerciais. Reutiliza os validadores e as consultas das ferramentas individuais. Uma tarefa do cartão usa o passo do negócio do mesmo grupo. | A conversa mostra as revisões separadamente. O pedido continua pendente se restar uma revisão sem recibo. |
| A próxima parte depende de um recurso ainda inexistente | A jornada exige a releitura da parte anterior. A mesma referência a um funil existente, por si só, não cria dependência. | A pessoa pode continuar depois de conferir a parte anterior. |
| Primeira confirmação de um conjunto do catálogo | O servidor verifica assinatura, vigência, empresa, pessoa, lista completa de IDs e acesso de cada revisão. Um único INSERT ordenado em assistant_plan_progress guarda as revisões como pendentes e preserva registros anteriores. Só o passo selecionado pode ser reservado e executado. | A tela informa que as outras revisões ficam salvas por sete dias. Em pedidos acima do limite de 60.000 bytes, cada revisão é salva ao iniciar. |
| Interrupção ou troca de sessão | Revisões salvas exige a pessoa e a empresa originais e confere o acesso atual antes de mostrar o conteúdo. As operações nativas mantêm auditoria e recibos. Uma resposta incerta exige consulta antes de outra execução. | A pessoa retoma o que falta, pode encerrar cada revisão e só vê o pedido conferido depois da releitura dos resultados. |

A gravação das revisões em conjunto não cria uma transação entre os efeitos comerciais. Cada confirmação tem efeito próprio. Criar uma entrada pausada não ativa a captação, cadastrar uma resposta não envia mensagens e preparar uma regra não a ativa. Entrega em canal externo exige conexão e recibo próprios.

## Homologação por perfil e entre áreas

| Pergunta | Fonte e limite | Como conferir |
| --- | --- | --- |
| Onde fica uma tela? | O manual prioriza o nome exato dentro dos destinos permitidos pelo servidor. Mantém os homônimos autorizados. Uma aula explica um caminho e não concede acesso. | Procurar pelo nome com a tela disponível e depois oculta. Separar a busca no catálogo da presença do módulo na empresa. |
| Quanto a IA consumiu? | A consulta de gestão usa a mesma fonte de Provedores em 30 dias. Exige a tela visível e a permissão atual para a pessoa e empresa. Se houver chamadas sem preço, a soma conhecida é parcial ou indisponível. | Comparar a contagem antes da própria consulta e não tratar o equivalente em API como fatura da assinatura. |
| Os cadastros pedidos estão na revisão? | A segunda leitura diferencia empresa, produto, proposta, campanha, seleção de prospecção e início de campanha. Omitir CNPJ, destinatários, textos privados e identificadores internos. Diferenciar estoque inicial zero de controle desligado. | Pedir cadastros independentes, conferir cada efeito após confirmação e repetir a mesma confirmação. A repetição deve ser recusada. |
| Qual revisão reabrir? | A lista usa a posição e o tamanho do grupo assinado, além do progresso de cada revisão. Títulos e dados do plano só são carregados após nova validação. | Trocar de empresa, reabrir em nova sessão, confirmar e conferir o registro de destino e um registro de controle. |

Uma ferramenta disponível no MCP não comprova uma execução pelo assistente. Registrar em separado a descrição da tela, a consulta implementada, a operação revisável e a evidência da versão avaliada. Comparar as permissões da conta com o catálogo geral. Um envio só conta como entregue quando existir recibo do canal.
