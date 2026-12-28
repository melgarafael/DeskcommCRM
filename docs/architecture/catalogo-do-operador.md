# Operações da conta na conversa do operador

A [conversa](conversa-do-operador.md) usa o [catálogo](../../lib/assistente-gerencial/catalogo/operacoes-revisaveis.ts) para
descobrir os efeitos disponíveis à pessoa. O servidor combina organização, papel, telas visíveis,
módulos e capacidades. A lista é um limite superior. Uma instalação pode oferecer apenas parte dela.

## Como um pedido vira uma mudança

1. Ao orientar, a IA pode explicar o efeito e consultar registros permitidos. As ferramentas de
   preparação ficam de fora. A pessoa não precisa conhecer os nomes técnicos da tabela abaixo.
2. Ao preparar, as [ferramentas](../../lib/assistente-gerencial/catalogo/ferramentas.ts) usam as referências desta conversa.
   Ambiguidades voltam como perguntas. O servidor separa revisões incompatíveis e não salva pelo chat.
3. A [integração](../../lib/assistente-gerencial/catalogo/integrar.ts) inclui os passos e os comprovantes na revisão assinada.
   Na confirmação, o servidor confere a pessoa, a empresa, as permissões e o estado do alvo outra vez.
   Os passos do catálogo usam o progresso persistente até quando há só um passo.
4. A execução usa a operação da área. Confira os recibos na revisão e o registro na área afetada.
   A trilha de auditoria identifica a pessoa e a empresa. Em caso de resposta perdida, consulte
   antes de repetir. Encerrar a revisão mantém os efeitos já confirmados.

Uma proposta em rascunho não reserva estoque. Preparar um público e iniciar o envio de uma
campanha exigem decisões separadas. Guardar um arquivo na Inbox não o envia. Uma operação clínica
depende da conexão da empresa e pode produzir efeito fora do CRM.

## Cobertura

O [teste da conversa](../../app/api/v1/assistente-gerencial/conversa/route.test.ts) verifica o
vínculo de cada identificador com uma ferramenta de preparação e a ausência dessas ferramentas
na orientação. O [teste de confirmação](../../lib/assistente-gerencial/catalogo/integrar.test.ts) cobre mudança de permissão,
adulteração e resposta perdida. Os testes por área abaixo usam dados controlados. Eles não
atestam uma execução real por linha. Antes de distribuir, valide o pedido em linguagem comum,
a revisão, a chamada direta equivalente e a releitura na instalação de teste.

### Contatos e funis

Consulta disponível — Registros, etapas, tarefas e responsáveis.

Testes da área — [fichas-do-plano](../../lib/assistente-gerencial/catalogo/fichas-do-plano.test.ts), [registro-comercial](../../lib/assistente-gerencial/catalogo/registro-comercial.test.ts), [tarefas-da-etapa](../../lib/assistente-gerencial/catalogo/tarefas-da-etapa.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `editar_negocio` | Editar título, valor ou previsão de fechamento do negócio | `revisar_operacao` |
| `criar_etapa` | Acrescentar etapa a um funil existente | `revisar_etapa_do_funil` |
| `renomear_etapa` | Renomear etapa de um funil | `revisar_etapa_do_funil` |
| `arquivar_etapa` | Arquivar etapa vazia de funil | `revisar_etapa_do_funil` |
| `ficha` | Conferir ou cadastrar contatos sem abrir conversa nem enviar mensagem | `preparar_objetivo` |
| `negocio` | Abrir ou reaproveitar negócio | `propor_plano` |
| `mover_negocio` | Mover negócio aberto entre etapas | `preparar_objetivo` |
| `tarefa` | Criar tarefa para mim ou para alguém da equipe | `propor_plano` |
| `editar_tarefa` | Editar título, prioridade, prazo, responsável e situação de tarefas existentes | `preparar_objetivo` |
| `apagar_tarefa` | Apagar definitivamente uma tarefa comercial avulsa | `revisar_registro_comercial` |
| `marcar` | Adicionar e remover marcadores de contato, negócio ou conversa selecionada | `revisar_registro_comercial` |
| `propor_dado` | Sugerir um dado informado pelo cliente para revisão na ficha | `revisar_registro_comercial` |
| `participante` | Vincular, alterar o papel ou desvincular outro contato | `revisar_registro_comercial` |
| `encerrar_negocio` | Encerrar o negócio como ganho ou perdido | `revisar_registro_comercial` |
| `retomar_negocio` | Criar outro negócio a partir de um encerrado | `revisar_registro_comercial` |
| `tratamento` | Corrigir telefone, e-mail ou nome de preferência do contato | `preparar_objetivo` |
| `responsavel_do_negocio` | Atribuir ou trocar o vendedor de um negócio aberto | `revisar_responsavel_do_negocio` |

### Captação e destino dos contatos

Consulta disponível — Entradas, recebimentos e destino no funil. A consulta por nome indica se a etapa ou o funil foram arquivados.

Testes da área — [operacao-revisada](../../lib/assistente-gerencial/catalogo/operacao-revisada.test.ts). A criação e a troca de destino deixam a entrada pausada. Ativar o recebimento exige uma decisão separada.

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `criar_entrada` | Criar entrada de contatos pausada em uma etapa do funil | `revisar_operacao` |
| `redirecionar_entrada` | Trocar o destino de uma entrada de contatos pausada | `revisar_operacao` |
| `estado_entrada` | Pausar ou reativar entrada de contatos | `revisar_operacao` |

### Vendas e campanhas

Consulta disponível — Produtos, modelos, segmentos e prévia de público.

Testes da área — [cadastro-comercial](../../lib/assistente-gerencial/catalogo/cadastro-comercial.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `selecao_prospeccao` | Selecionar empresas na lista de prospecção | `selecionar_empresas_da_prospeccao` |
| `preparar_publico` | Preparar a lista de destinatários | `revisar_acao_de_campanha` |
| `iniciar_campanha` | Autorizar o início de uma campanha preparada | `revisar_acao_de_campanha` |
| `empresa` | Cadastrar empresa | `preparar_objetivo` |
| `produto` | Cadastrar produto | `preparar_objetivo` |
| `proposta` | Criar rascunho de proposta | `preparar_objetivo` |
| `campanha` | Criar rascunho de campanha | `preparar_objetivo` |
| `sugerir_campo` | Separar dados do documento para revisão no negócio, sem aplicar ao cartão | `preparar_objetivo` |
| `diagnostico_comercial` | Registrar o diagnóstico aprovado na ficha preservando textos da equipe | `preparar_objetivo` |

### Atendimento

Consulta disponível — Conversa, fila, atendentes, casos e retornos.

Testes da área — [apoio-da-inbox](../../lib/assistente-gerencial/catalogo/apoio-da-inbox.test.ts), [operacao-ia](../../lib/assistente-gerencial/catalogo/operacao-ia.test.ts), put("desfechos.test",teste), [desfechos](../../lib/assistente-gerencial/catalogo/desfechos.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `nota_interna` | Registrar nota interna na conversa | `propor_plano` |
| `setor_da_conversa` | Encaminhar conversa ao setor | `propor_plano` |
| `criar_resposta` | Criar resposta rápida sem enviar | `revisar_operacao` |
| `editar_resposta` | Editar resposta rápida sem enviar | `revisar_operacao` |
| `incluir_excecao` | Ignorar um aviso do aparelho para a pausa da IA | `revisar_operacao` |
| `remover_excecao` | Remover uma exceção de pausa da IA | `revisar_operacao` |
| `pausar_ia` | Pausar a IA e assumir se a conversa estiver sem responsável | `revisar_operacao_ia` |
| `retirar_pausa` | Retirar pausa da IA em conversa sem atendente | `revisar_operacao_ia` |
| `devolver_atendimento` | Liberar atendimento humano e devolver a conversa à IA | `revisar_operacao_ia` |
| `sugerir_reativacao` | Sugerir retomada para decisão da equipe | `revisar_operacao_ia` |
| `agendar_retorno` | Agendar um retorno para o cliente | `revisar_operacao_ia` |
| `cancelar_retorno` | Cancelar um retorno agendado | `revisar_operacao_ia` |
| `iniciar_fluxo` | Iniciar acompanhamento publicado para um contato | `revisar_operacao_ia` |
| `rascunho_inbox` | Guardar rascunho para revisão na Inbox | `revisar_apoio_inbox` |
| `arquivo_inbox` | Guardar arquivo na conversa sem enviar | `revisar_apoio_inbox` |
| `anotar_caso` | Acrescentar nota ao caso | `revisar_apoio_inbox` |
| `resolver_caso` | Resolver caso com nota sem responder ao cliente | `revisar_apoio_inbox` |
| `editar_setor` | Alterar nome ou descrição de um setor da equipe | `revisar_setor_da_equipe` |
| `encerrar_conversa` | Encerrar conversa sem pesquisa | `revisar_desfecho` |
| `reabrir_conversa` | Reabrir conversa encerrada | `revisar_desfecho` |
| `encerrar_caso` | Encerrar definitivamente um caso sem resposta ao cliente | `revisar_desfecho` |
| `repasse` | Encaminhar conversa a um atendente | `preparar_objetivo` |

### Agenda

Consulta disponível — Disponibilidade, compromissos, tipos e responsáveis.

Testes da área — put("desfechos.test",teste), [desfechos](../../lib/assistente-gerencial/catalogo/desfechos.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `reservar` | Reservar horário para um contato | `propor_plano` |
| `confirmar` | Confirmar compromisso pendente | `revisar_compromisso` |
| `compareceu` | Registrar presença | `revisar_compromisso` |
| `faltou` | Registrar falta | `revisar_compromisso` |
| `remarcar` | Remarcar um compromisso da Agenda | `revisar_compromisso` |
| `cancelar` | Cancelar um compromisso da Agenda | `revisar_compromisso` |
| `responsavel_do_tipo` | Escolher responsável padrão do tipo de agendamento | `revisar_responsavel_da_agenda` |

### Clínicas

Consulta disponível — Paciente, vínculo, agenda e horários conforme a conexão.

Testes da área — [clinica-do-operador](../../lib/assistente-gerencial/catalogo/clinica-do-operador.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `cadastrar_paciente` | Cadastrar paciente no Amigo pelo contato e vincular | `revisar_alteracao_amigo` |
| `vincular_paciente` | Vincular paciente existente ao contato no Amigo | `revisar_alteracao_amigo` |
| `alterar_paciente` | Corrigir o nome do paciente no Amigo | `revisar_alteracao_amigo` |
| `confirmar_consulta` | Confirmar presença futura no Amigo | `revisar_alteracao_amigo` |
| `remarcar_consulta` | Remarcar consulta no Amigo | `revisar_alteracao_amigo` |
| `cancelar_consulta` | Cancelar consulta no Amigo | `revisar_alteracao_amigo` |
| `reservar_amigo` | Reservar horário no Amigo para um paciente vinculado | `revisar_reserva_clinica` |
| `reservar_feegow` | Reservar consulta particular no Feegow para paciente cadastrado | `revisar_reserva_clinica` |

### Configuração da IA

Consulta disponível — Configuração, materiais e vínculos do agente.

Testes da área — [configuracao-de-ia](../../lib/assistente-gerencial/catalogo/configuracao-de-ia.test.ts).

| Operação | Efeito explicado e sujeito a confirmação | Preparação |
|---|---|---|
| `testar_agente` | Simular atendimento com o rascunho do agente sem enviar | `preparar_agente` |
| `publicar_agente` | Publicar versão do agente | `revisar_versao_do_agente` |
| `reverter_agente` | Restaurar e publicar versão anterior do agente | `revisar_versao_do_agente` |
| `agente` | Preparar agente de atendimento em rascunho | `preparar_implantacao` |
| `fluxo` | Preparar acompanhamento em rascunho | `preparar_implantacao` |
| `automacao` | Preparar regra de automação pausada | `preparar_implantacao` |
| `memoria` | Registrar memória ativa da empresa | `preparar_objetivo` |
| `material` | Cadastrar material de perguntas e respostas | `preparar_objetivo` |
| `acervo` | Acrescentar materiais ao rascunho do agente | `preparar_objetivo` |
| `roteador` | Configurar intenções no roteador pausado | `preparar_objetivo` |

## Rotinas, simulações e ajustes

A [conversa](../../app/api/v1/assistente-gerencial/conversa/route.ts) registra também as
[ferramentas de rotina](../../lib/assistente-gerencial/catalogo/ferramentas-de-rotina.ts).
Elas reutilizam os recursos do catálogo. Não some a quantidade de ferramentas à de operações.
As três leituras estão disponíveis durante a orientação. As demais preparam revisões assinadas.

| Ferramenta | O que o operador pode pedir | Limite e resultado a conferir |
| --- | --- | --- |
| `conferir_rotina` | Verificar se um agente, uma regra e um acompanhamento estão ligados | Distinguir vínculo salvo, habilitação e publicação. |
| `ensaiar_rotina` | Saber se o evento e os filtros permitem a ação | Usar entradas fictícias. Uma regra pausada continua pausada. |
| `ensaiar_followup` | Percorrer o rascunho com um relógio de teste | Mostrar a espera e o ponto em que seria preciso sair da simulação. |
| `propor_rotina` | Combinar rascunhos e reaproveitar um fluxo salvo | Até quatro recursos por revisão. O servidor resolve a ordem, os IDs e os vínculos. |
| `propor_espera` | Mudar uma espera fixa no rascunho | Preservar posições, rótulos manuais e os demais nós. Conferir o desenho completo. |
| `preparar_agente` | Ajustar a instrução ou testar uma fala no rascunho | Exige administração da empresa. O teste pode consumir créditos e salva a prévia. |
| `preparar_etiqueta_da_regra` | Corrigir a etiqueta de saída sem mudar o filtro | Conferir a condição e a ação separadamente. O editor ou o diagnóstico identifica a regra. |
| `preparar_vinculo_da_regra` | Acrescentar um acompanhamento a uma regra pausada | Manter as ações anteriores, conferir o agente e reler a regra ainda pausada. |
| `propor_publicacao` | Publicar o desenho salvo após revisar o alcance | Exibir vínculos ativos. A ativação de uma regra exige nova revisão. |
| `preparar_retomada` | Retomar uma inscrição pausada manualmente | Revalidar contato, pausa e tempo restante. A retomada pode levar ao envio após a avaliação do motor. |

A tarefa por origem usa a operação de automação existente com a ferramenta `propor_rotina`. A revisão da ativação ou pausa vem em `propor_plano`. Confira os [filtros e o percurso](autonomia-do-operador.md) e os [testes de captação](../../lib/assistente-gerencial/catalogo/tarefa-da-entrada.test.ts). As ferramentas existentes ganharam um novo tipo de regra.

### Como auditar uma alteração

A conversa usa a empresa e a pessoa da sessão. Na Inbox, uma referência só aponta um candidato.
O servidor volta à conversa e exige relação com o registro. A confirmação continua pela
[rota de planos](../../app/api/v1/assistente-gerencial/plano/route.ts). A operação da área grava
o efeito, e a [releitura](../../lib/assistente-gerencial/catalogo/executar-plano.ts) confere
o estado para devolver o recibo. Sobre uma resposta perdida, pedir conferência não pode
disparar a gravação novamente. A revisão expira e o progresso fica disponível por até sete dias.

Uma solicitação de primeiro contato externo exige que o esquema nativo reconheça a autorização
específica. Quando a instalação não oferece essa proteção, a preparação para antes de salvar.
O ensaio não dispara mensagens nem comprova entrega.

### Teste de regressão

Peça para trocar uma espera e conectar um agente novo ao mesmo desenho. Confira a revisão
antes de qualquer gravação. Mude a versão em outra aba e confirme que a revisão antiga não
sobrescreve o desenho. No caminho válido, confira o tempo, o rótulo e as posições. Verifique o
resultado pela chamada direta equivalente e pela conversa com os mesmos dados.
Os [testes das rotinas](../../lib/assistente-gerencial/catalogo/rotinas.test.ts) e
[da conversa](../../app/api/v1/assistente-gerencial/conversa/route.test.ts) cobrem o motor,
a montagem e a separação entre orientar e preparar.
