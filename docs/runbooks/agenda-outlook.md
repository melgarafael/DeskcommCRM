# Agenda do Outlook (Microsoft 365 e conta pessoal)

O horário ocupado no Outlook de cada pessoa deixa de ser oferecido no CRM. Vem desligado.

## O que faz e o que não faz

| Faz | Não faz (ainda) |
|---|---|
| cada pessoa conecta a própria conta | publicar serviço com vagas ou bloqueio de serviço |
| lê o ocupado das agendas marcadas, de ontem a 90 dias | reenviar o link do Teams por conversa (só o Meet tem) |
| relê cada agenda a cada 5 minutos | aviso imediato de mudança (webhook do Graph) |
| desconectar apaga tokens, agendas e ocupação lida | agendas compartilhadas por outra pessoa |
| leva à agenda escolhida o que se marca no CRM, com convite | publicar em duas agendas (Google e Outlook) |

O assunto, o corpo e os convidados dos eventos não são lidos nem guardados.

## Compromissos do CRM no Outlook

Cada pessoa escolhe em Configurações › Agenda › **Agenda do Outlook que recebe seus compromissos**.
Vale para o que for marcado ou alterado depois da escolha. A rodada de um minuto
(`agenda-microsoft-sync`) leva a mudança; o que muda no Outlook é percebido em cerca de 5 minutos.

A rodada tem duas filas. Compromisso novo, alterado no CRM ou com conflito já decidido vai
primeiro (25 por rodada na instalação). O que está em dia é conferido em lote, uma leitura por
agenda (até 500 compromissos por rodada), e só o que diferir é lido um a um (25 por rodada).
Cada compromisso também é lido sozinho uma vez por dia. Organização parada e quem saiu dela
não entram na fila.

Se a resposta da Microsoft se perde na criação, a tentativa seguinte procura o evento pela chave
enviada e o adota. A busca vai de 31 dias atrás a um ano à frente.

| Situação | O que acontece |
|---|---|
| marcado, remarcado ou cancelado no CRM | o evento é criado, alterado ou excluído |
| remarcado ou excluído no Outlook | o compromisso é remarcado ou cancelado |
| os dois mudaram, ou o novo horário já está ocupado | conflito na tela; a pessoa escolhe qual vale |
| cancelado no CRM e alterado no Outlook | a pessoa escolhe excluir o evento ou deixá-lo no Outlook; o compromisso continua cancelado |
| evento excluído no Outlook e depois restaurado | o compromisso continua cancelado; o evento volta a contar como horário ocupado |
| trocou o responsável | o evento sai da agenda antiga e vai para a do novo, se ele tiver escolhido uma |
| desconectou | os eventos já criados ficam no Outlook; o CRM para de acompanhá-los |
| contato anonimizado | o CRM para de escrever; o evento já criado precisa ser apagado à mão no Outlook |

## Ligar (quem administra a instalação, uma vez)

1. Em <https://entra.microsoft.com> › Registros de aplicativo › Novo registro.
2. Tipos de conta: "qualquer diretório organizacional e contas pessoais" (ou só o seu diretório).
3. Autenticação › adicionar plataforma **Web** com o endereço mostrado em **Administração › Agenda do Outlook**
   (`https://SEU-DOMINIO/api/v1/agenda/microsoft/callback`).
4. Permissões de API › Microsoft Graph › delegadas: `User.Read`, `Calendars.ReadWrite`, `offline_access`.
5. Certificados e segredos › novo segredo do cliente. Copie o **Valor** (não o ID do segredo).
6. Na tela do CRM, cole o ID do aplicativo, o valor do segredo e, se o app for de um diretório só,
   o ID do diretório.

## Conectar (cada pessoa)

Agenda › **Conectar Outlook** › entrar com a própria conta › aceitar. A agenda principal passa a contar;
as outras se marcam em Configurações › Agenda › Contas e calendários do Outlook.

## Link do Microsoft Teams

O tipo de atendimento escolhe o local **Microsoft Teams** (Configurações › Agenda). Quando o
compromisso é criado no Outlook de quem o conduz, o pedido leva `isOnlineMeeting` com o provedor
`teamsForBusiness`, e o `onlineMeeting.joinUrl` da resposta vai para `meeting_url` (estado `ready`).
Sem link na resposta, o estado vira `failed` e o lembrete segue sem link.

- Só vale na criação do evento. Mudar o tipo de um compromisso que já está no Outlook não gera link.
- Só para quem tem agenda de destino do Outlook. Sem ela o estado fica `not_requested` e o lembrete
  espera o link até perto do horário e segue sem ele.
- Conta pessoal (outlook.com) em geral não tem `teamsForBusiness`: o evento nasce sem link. Não foi
  medido com conta real.
- Só endereços `teams.microsoft.com`, `teams.microsoft.us` e `teams.live.com` em `https` são aceitos.
- O link não entra no local do evento, para o texto não mudar a cada volta.

## Quando algo não funciona

| Sintoma | Causa provável |
|---|---|
| a agenda não aparece como destino | conta conectada antes da escrita (reconecte) ou agenda sem permissão de edição |
| compromisso do Teams sem link | conta sem Teams (pessoal ou sem licença) ou sem agenda de destino do Outlook |
| compromisso não chegou | já existia antes da escolha, a pessoa tem destino no Google, ou é um serviço |
| "o administrador de TI aprove o aplicativo" | o diretório da empresa bloqueia consentimento do usuário. A TI precisa conceder |
| pessoas de **outras** empresas não conseguem autorizar | app multilocatário sem verificação de editor |
| `redirect_uri` recusado | o endereço registrado difere do mostrado na tela, byte a byte |
| todas as contas pedem reconexão | o segredo do cliente venceu; gere outro e salve na tela |
| "precisa ser reconectada" numa conta só | senha trocada ou acesso revogado; a pessoa reconecta. O que já foi lido continua bloqueando |
