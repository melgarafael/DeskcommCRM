# Assistente do CRM, Studio visual e assistentes dos canvases

Esta contribuição acrescenta apresentação compartilhada aos editores existentes e assistentes que propõem mudanças em rascunhos. A operação do CRM continua usando suas rotas e motores atuais.

## Assistente contextual do CRM

O botão flutuante fora dos canvases é o **Assistente do CRM**, não o Studio visual. Ele aparece para manager ou superior e recebe somente um identificador de tela allowlisted. A organização e o papel continuam vindo da sessão.

Na configuração de um agente, o servidor produz um retrato somente de leitura: estado do agente, existência de versão publicada, ferramentas de agenda, quantidade de tipos de agendamento ativos, estado do canal e códigos das execuções recentes. Follow-up, automação, Studio, conexões e agenda também possuem retratos mínimos próprios. Cada consulta usa a organização da sessão e não envia ao modelo prompts, grafos, mensagens, contatos, chaves, números ou tokens. Falha de leitura aparece como “não verificado”; não é convertida em diagnóstico positivo.

O retrato orienta a conversa, mas não altera o CRM. Persistir, publicar, ativar, enviar ou excluir continuam fora da autoridade do assistente global.

### Preparação para voz

O compositor possui uma porta de apresentação para uma entrada adicional. Ela não grava áudio nem chama transcrição nesta contribuição. Uma integração futura poderá inserir ali um botão de microfone e preencher o mesmo texto editável; a transcrição deverá ser revisada e enviada pela pessoa, nunca executada automaticamente.

## Autoridade e limites

- A organização vem da sessão; a interface e as rotas exigem manager ou superior.
- O caminho recebido do navegador é tratado como não confiável, reduzido a um catálogo de telas e revalidado contra a organização ao consultar recursos.
- As ferramentas de IA retornam propostas estruturadas validadas com Zod. Elas não salvam, publicam, ativam nem enviam mensagens.
- O assistente de automações recebe o schema canônico das ações, não um JSON livre. Para uma mensagem com um único canal disponível, o modelo pede apenas “canal único” e o servidor resolve o UUID depois da resposta, com filtro pela organização; o identificador do canal não entra no prompt.
- A aplicação exige que o rascunho ainda corresponda ao estado lido pela IA. Alteração manual concorrente recusa a proposta.
- O seletor explícito de modelo é opt-in apenas nos pontos gerenciais; não muda o agente publicado. Orçamento e credenciais continuam no motor oficial.
- O atendimento não recebe o assistente exclusivo de follow-up.

## Dados e retenção

Os assistentes dos editores de follow-up e automação pertencem ao núcleo. Por isso, `canvas_ai_histories` existe em toda instalação e guarda somente a conversa temporária desses editores e do Studio. O histórico é separado por organização, superfície e recurso. Seu prazo é fixado no banco na primeira mensagem e não é renovado pelas seguintes. GET não produz escrita; o cron de retenção remove o vencido. Os registros de auditoria guardam ator, recurso e ação, sem conteúdo das conversas.

O Studio é um módulo nativo opcional, provisionado pelo mecanismo ADR-0002. A tabela `studio_spaces`, suas políticas e seu gatilho só são criados por `fn_studio_provisionar()`. Sem o módulo instalado, a navegação não oferece a porta, o layout responde como recurso ausente e as APIs do Studio devolvem 404. Quando instalado, o espaço salva grafo, enquadramento e estilo das ligações apenas por ação explícita. Excluir um espaço limpa seu histórico na mesma transação.

O mapa visual está em [architecture/studio-visual.architecture.json](architecture/studio-visual.architecture.json). A documentação antiga das etapas da instalação personalizada não é a fonte desta implementação.

## Divisão para revisão

Os componentes e ajustes dos editores existentes permanecem no núcleo. O Studio usa o contrato oficial de módulo nativo opcional porque precisa de UI, rotas e tabela próprias — capacidades que uma extensão declarativa não oferece. Isso não presume aprovação do produto pelo mantenedor; apenas evita impor a tabela e a navegação do Studio a instalações que não escolheram o módulo.

## Living System Checklist

1. Entrada: pessoa autenticada, tela allowlisted, rascunho atual e resposta estruturada da IA.
2. Saída: orientação contextual, editor de follow-up, designer de automação e mapa do Studio.
3. Registro: chamadas no motor oficial, ações `assistant.history_*` no histórico e `studio.space_*` na persistência dos espaços.
4. Tela: histórico e erro no próprio canvas; auditoria no painel existente.
5. Porta: `/app/assistente` no catálogo, condicionada ao módulo `studio`; editores nas rotas existentes.
6. Anti-morte: erro e leitura indisponível ficam explícitos; o diagnóstico orienta como verificar novamente e nenhuma proposta ativa ações sozinha.
7. Configuração: credenciais existentes, seletor local e painéis do canvas.
8. Continuidade: a pessoa revisa a proposta antes de salvar ou publicar.
9. Retorno: a pessoa verifica a correção na tela; edição concorrente é recusada e desfazer preserva alterações manuais posteriores.
10. Mapa: studio-visual.architecture.json representa os consumidores e a persistência.

## Validação necessária

Além dos gates estáticos e unitários, a homologação exige aplicar o baseline em banco fresco, aplicar a migration sobre banco existente, executar os invariantes de isolamento e provar a jornada no navegador. Nenhum desses testes deve usar a instalação comercial.
