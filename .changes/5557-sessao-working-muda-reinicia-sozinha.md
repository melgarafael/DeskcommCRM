---
impacto: nada_mudou
secao: corrigido
titulo: A sessão que diz "Conectado" mas não recebe mensagens volta sozinha
---

Uma sessão do WhatsApp podia ficar com o status "Conectado" no painel e no servidor de WhatsApp, sem receber nenhuma mensagem e com os envios parados sem confirmação — numa instalação real, por cerca de 12 horas, sem ninguém ser avisado. O conserto não mexe nas sessões caídas por bloqueio da plataforma (`FAILED`/`SCAN_QR_CODE`) nem nas paradas (`STOPPED`), que continuam exigindo a ação de sempre. Só a sessão que AFIRMA estar conectada, tem envio sem confirmação e não recebe entrada há mais de uma hora é reiniciada pelo próprio servidor de WhatsApp, sem deslogar e sem pedir o QR. São no máximo dois reinícios por sessão em uma hora; se não resolver, a Central de avisos mostra "Sessão travada" com o horário da última mensagem recebida e a orientação de ler o QR em Conexões, e o aviso fecha sozinho quando a sessão volta a receber. Quando o envio sem confirmação se concentra num único destinatário, a sessão não é reiniciada: a Central mostra um aviso mais leve, "Aparelho sem confirmação", sem pedir para ler o QR. Nada a fazer na atualização.
