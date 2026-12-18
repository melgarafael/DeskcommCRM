# Módulo Feegow

Piloto opcional para consultas particulares na unidade configurada por organização. O módulo nasce desligado. O dono da instalação instala em **Administração → Módulos**. Um administrador da clínica abre **CRM → Feegow**, informa o token da API pública e clica em **Testar conexão** para carregar as unidades. Depois seleciona unidade, fuso e as operações disponíveis para os agentes. Para autorizar marcações, teste a conexão com a unidade selecionada, escolha **Profissional que o agente pode consultar e marcar** e salve. O agente oferece vagas e marca para o profissional configurado. O profissional escolhido também limita estas consultas do agente: horários livres, dias com vaga, profissionais disponíveis e a lista de profissionais. As consultas sobre o próprio paciente (profissionais que o atenderam e marcações dele) não passam por essa trava. Com o campo vazio, o que só é possível sem marcação automática, o agente consulta todos os profissionais da unidade. A equipe continua vendo a agenda de todos na tela. O salvamento valida a unidade e guarda a credencial cifrada. Uma conexão existente pode ser testada ou editada com o campo do token em branco. Nenhum horário disponível pode ser um resultado legítimo do teste.

Para o atendimento, no editor de agentes use o pacote **Consultas no Feegow** ou selecione **Consultar vagas no Feegow** no modo avançado. Marque **Marcar consulta no Feegow** individualmente, publique o agente e autorize as marcações na tela Feegow da clínica. O agente deve pedir confirmação explícita da data e hora e usar a conexão e a seleção que recebeu na consulta de vagas. Habilite a consulta de locais, profissionais, especialidades e tipos de atendimento para o agente localizar uma combinação. Para uma seleção dinâmica, a marcação exige que o Feegow retorne o valor particular em centavos no catálogo. O módulo procura o paciente pelo telefone do contato do turno e pela data de nascimento. Na primeira consulta, com autorização do paciente, o agente envia nome completo e CPF para cadastrar. CPF já utilizado, telefone compartilhado ou cadastro ambíguo levam à recepção.

Antes de enviar a marcação ao Feegow, o CRM verifica a vaga e registra o pedido. Repetir a mesma seleção, data e hora para o mesmo contato recupera o protocolo já confirmado. Uma resposta incerta bloqueia outro envio para revisão e encaminha a conversa à recepção. Em caso de recusa com vaga ocupada, o agente oferece outro horário. A recepção acompanha os protocolos e os pedidos incertos em **CRM → Feegow → Agenda → Protocolos de agendamento** e confere na agenda oficial antes de remarcar. O recibo não armazena CPF, telefone nem data de nascimento e é removido ao anonimizar o contato.

A página usa os mesmos componentes de cabeçalho, painéis, campos e seletores da integração Amigo. O cabeçalho inclui **Abrir agenda**, e o formulário organiza token, unidade e fuso em duas colunas em telas grandes. As opções ainda indisponíveis, como os lembretes, são identificadas na tela.

## Agenda e catálogos

Em **CRM → Feegow → Agenda**, selecione a data e clique em **Consultar agenda**. A tela lê as vagas e as consultas já registradas para o profissional, a unidade e o local configurados. Se uma consulta à API falhar, a tela identifica a seção indisponível e mantém a outra disponível. O resultado é uma consulta ao Feegow, sem importar pacientes ou criar compromissos no CRM.

Quando o Feegow é a agenda principal, a grade de horários e o Quadro na Agenda do CRM não consultam vagas locais. A faixa da Agenda indica onde consultar os horários: a gestão recebe o link para a aba Agenda do Feegow e o atendimento é orientado a procurar a equipe responsável.

Na aba **Agenda**, use **Escolher local, especialidade, profissional e consulta** para filtrar as vagas na unidade padrão. Use **Consultar agenda geral** para ver as consultas da unidade na data, por protocolo, horário e situação.

Após salvar a primeira conexão, marque **Usar Feegow como agenda principal** em **Configuração** e salve. A Agenda do CRM aponta a equipe de gestão para a aba Agenda do Feegow, e as ferramentas de agenda local deixam de ofertar vagas novas. A equipe marca consultas no Feegow Clinic e o agente usa a ferramenta de marcação do Feegow quando habilitada. Os compromissos existentes continuam na agenda de origem. Com os dois provedores ativos para a mesma organização, o Feegow assume a prioridade para consultas novas. Se trocar o token, salve-o e reative a agenda em seguida.

Em **Catálogos**, selecione o cadastro e clique em **Consultar catálogo**. É possível conferir unidades, locais, profissionais, especialidades, consultas particulares e convênios com seus planos. A conexão deve estar salva.

## Pacientes

Em **CRM → Feegow → Pacientes**, a equipe com papel de gestão pode buscar pelo CPF, telefone com DDD ou data de aniversário. O resultado mostra nome e ID no Feegow. O agente pode consultar o cadastro mínimo, as consultas e os médicos ativos de um paciente após confirmar o número do contato da conversa e a data de nascimento. A agenda geral e os aniversariantes são consultas da equipe.

## Escopo desta fatia

A tela Feegow lista os recibos. O validador da conversa recebe o protocolo após conferir o recibo do contato no CRM. A projeção de eventos na grade do CRM, os lembretes, a reconciliação automática, a edição e o vínculo de pacientes, a confirmação de chegada, a remarcação e o cancelamento ainda precisam de implementação. O catálogo oferece convênios e planos. Produtos do convênio não foram implementados. O espelhamento no Google Agenda faz parte de uma etapa posterior. Configure o agente piloto para consultar somente o Feegow ao oferecer esses horários.

Configuração → conexão cifrada → consulta de vagas → agente. Confirmação do paciente → ferramenta de agendamento → recibo durável → API Feegow → protocolos na aba Agenda. Falha de resposta → recibo retido → revisão humana.

[API oficial do Feegow](https://docs.feegow.com/)
