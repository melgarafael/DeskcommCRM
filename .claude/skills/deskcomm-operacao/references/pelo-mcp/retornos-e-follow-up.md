# Retornos e follow-up

Serve para quando a pessoa pede para voltar a falar com um cliente mais adiante, ou para pôr um contato num acompanhamento automático. São duas coisas diferentes, e convém dizer à pessoa qual das duas você vai usar:

- **Retorno marcado.** Um horário combinado para um contato. Na hora marcada o sistema abre um atendimento do assistente de IA para esse contato, com o motivo e a promessa que você gravou, e o assistente pode escrever para ele. O cliente não fica sabendo que o retorno foi marcado. Não é compromisso de agenda.
- **Inscrição em fluxo.** Põe o contato num fluxo de follow-up que alguém já montou e publicou na tela Follow-ups. O fluxo começa a correr logo depois da inscrição; o que ele envia, quando e quantas vezes é o que está desenhado nele.

Nos dois casos o resultado pode ser mensagem saindo para um cliente sem ninguém apertar enviar. Vale a regra de mensagem a cliente: só com pedido explícito da pessoa, e dizendo antes para quem, quando e com qual promessa ou qual fluxo. Antes de marcar ou inscrever, leia `crm_get_contact` com `{"contact_id": "<contacts[].id>"}`: com `is_blocked: true`, não marque nem inscreva, e diga que o contato está bloqueado.

## Antes de começar

`crm_get_guide` sem argumentos devolve `seu_token.papel` e `seu_token.escreve`. A leitura do passo 1 aceita o papel `agent`. Marcar, cancelar e inscrever pedem papel `ai_operator` ou maior e `escreve: true`. Um token criado sem papel declarado vale `agent`: ele lê os retornos e não marca nenhum. Se o token não alcança a ação, relate o que leu, diga o que falta e não ofereça marcar.

## Passos

1. **O que já está marcado.** `crm_list_followups` com `{"contact_id": "<contacts[].id de crm_search_contacts>"}`, ou com `lead_id` e o id do negócio. Devolve `retornos[]` com `id`, `quando`, `prometido_para`, `situacao`, `motivo`, `promessa`, `cancelado_em` e `motivo_do_cancelamento`. Sem `limit` vêm 20; o máximo é 100. Sem contato nem negócio a lista volta vazia, com `motivo` e `mensagem`.
   - `situacao` igual a `agendado`: ainda vai acontecer.
   - `disparado`: a hora chegou e o atendimento foi aberto. Isso não diz se uma mensagem saiu.
   - `nao_disparado`: a hora chegou com a empresa parada e nada foi aberto.
   - `cancelado`: veja `motivo_do_cancelamento`.

   Esta leitura mostra só retornos marcados. Ela não lista fluxos nem diz em qual fluxo um contato está inscrito.
2. **Marcar um retorno.** `crm_schedule_followup` com `{"contact_id": "<contacts[].id>", "in_hours": 48, "reason": "Cliente pediu para falar depois do pagamento", "promise": "Retomar a proposta e perguntar se o pagamento saiu"}`.
   - Mande `contact_id` ou `lead_id`. Com `contact_id`, o negócio é achado sozinho e pode não haver nenhum.
   - O horário vai em `in_hours` (horas a partir de agora, até 4.320) ou em `promised_at` (data e hora com fuso). Se vierem os dois, vale `in_hours`. Prefira `in_hours`: evita erro de fuso.
   - `reason` (por que voltar) e `promise` (o que foi combinado) são obrigatórios. O assistente lê os dois na hora do retorno: escreva o que ele precisa saber. `context` é opcional.
   - Resposta com `agendado: true`: traz `retorno_id`, `quando`, `lead_id` e `contact_id`. O `quando` pode diferir em segundos do pedido.
   - Resposta com `agendado: false`: leia `motivo`. `ja_existe_retorno`: cada contato tem um retorno vivo por vez; a resposta traz `retorno_existente` (`id`, `quando`, `motivo`). Não marque outro: mostre o que existe e pergunte se é para cancelar e remarcar. `instante_no_passado` e `instante_fora_da_janela`: cedo ou longe demais; leia a `mensagem`. `quando_ausente` e `instante_invalido`: faltou ou veio torto o horário. `negocio_nao_encontrado`, `negocio_sem_contato` e `cliente_nao_encontrado`: confira o id. `contato_bloqueado`: o contato bloqueou o atendimento; não tente de novo e diga isso à pessoa.
   - Ao marcar, a única checagem sobre o contato poder receber mensagem é o bloqueio (`contato_bloqueado`). Na hora, o assistente passa pelas mesmas travas de qualquer atendimento (contato bloqueado, conversa com uma pessoa, assistente pausado): um retorno `disparado` pode terminar sem mensagem. As travas estão no roteiro `diagnostico-do-assistente`.
3. **Cancelar um retorno.** `crm_cancel_followup` com `{"followup_id": "<retornos[].id do passo 1>", "reason": "Cliente já respondeu"}`. Devolve `cancelado: true`, ou `cancelado: false` com `motivo` igual a `nao_encontrado` ou `ja_encerrado` (e a `situacao` em que ele ficou). Para remarcar, cancele e marque de novo. Esta ferramenta cancela só retorno marcado: ela não tira ninguém de um fluxo.
4. **Inscrever num fluxo.** Você precisa do id do fluxo, e só há uma leitura que o mostra: `crm_list_stages` com `{"pipeline_id": "<pipelines[].id de crm_list_pipelines>", "incluir_fluxos": true}` devolve, em cada etapa, `fluxos[]` com `id` e `name`, mas só dos fluxos que aquela etapa dispara. Para qualquer outro fluxo, peça o id à pessoa, que o vê na tela Follow-ups. Depois `crm_enroll_followup_flow` com `{"contact_id": "<contacts[].id>", "flow_id": "<fluxos[].id>"}`.
   - Resposta com `inscrito: true`: traz `enrollment_id`. O fluxo já está correndo; não há ferramenta aqui para ler o andamento nem para encerrar a inscrição. Diga isso antes de inscrever.
   - Resposta com `inscrito: false`: leia `motivo` e `mensagem`. `conflict`: o contato já está num follow-up ativo, e só cabe um por contato; não tente de novo. `flow_not_active`: o fluxo não está publicado. `flow_not_enrollable`: aquele fluxo não aceita inscrição direta. `not_found`: fluxo ou contato não existe nesta organização. `service_channel_not_found`: não há número conectado para o fluxo usar. `contact_blocked`: o contato bloqueou o atendimento; não tente de novo.

## O que não dá para fazer por aqui

- Criar, editar ou publicar um fluxo de follow-up: tela Follow-ups, no menu Agente de IA.
- Ver quem está inscrito num fluxo, em que passo está, ou tirar alguém dele: tela Follow-ups.
- Ligar um fluxo a uma etapa do funil: tela Follow-up por etapa, nas configurações.
- Enviar a mensagem do retorno você mesmo: quem escreve na hora é o assistente, com as instruções publicadas dele.

## Como relatar

Diga o que foi marcado com o `quando` devolvido, não com o que você pediu. Se o contato já tinha retorno ou follow-up ativo, diga isso em vez de insistir. Depois de marcar ou cancelar, confira com a leitura do passo 1.
