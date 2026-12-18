---
impacto: capacidade_nova
secao: adicionado
titulo: O administrador agenda a atualização do sistema para um dia e uma hora, e todos os usuários são avisados
---

Em Configurações › Atualização, quando há uma versão nova, o administrador da instalação passa a ter o bloco "Agendar atualização": ele escolhe a data e a hora de início (entre 30 minutos e 30 dias a partir de agora, no fuso do navegador, que a tela informa) e clica em "Agendar". A atualização começa em até 5 minutos depois do horário escolhido; se o servidor tiver uma janela de manutenção configurada, ela só começa quando essa janela abrir. Se não começar em até 30 minutos depois do horário (por exemplo, porque o servidor estava desligado), ela não começa mais sozinha: a tela avisa, e o administrador escolhe um novo horário ou cancela. A versão a ser instalada fica definida no momento do agendamento: se sair uma versão mais nova, a tela avisa e, para instalá-la, basta cancelar e agendar de novo. Enquanto a atualização não começa, o administrador pode usar "Trocar horário" ou "Cancelar agendamento da atualização", e a tela mostra o motivo quando o início é adiado. Os outros botões da tela ("Atualizar agora", "Voltar para a versão anterior" e "Forçar atualização") continuam disponíveis e, se forem usados, dispensam o agendamento. O agendamento também é descartado se quem agendou deixar de ser administrador da plataforma antes do horário.

Todos os usuários de todas as organizações são avisados. Ao entrar no sistema ou recarregar a página, uma vez por sessão, aparece um "Aviso de manutenção" com a frase "Atualização do sistema agendada para {data} às {hora} ({fuso}), com previsão de 15 a 30 minutos para retorno.", e uma faixa no topo da tela, que cada pessoa pode fechar, permanece até a atualização terminar. Nenhum dos dois mostra a versão nem quem agendou. Quem entra pelo acesso de suporte vê só a faixa. O aviso e a faixa refletem o cancelamento ou a troca de horário em cerca de um minuto, e os textos estão disponíveis em português, espanhol, inglês, francês e português de Portugal.

Contribuição de @strnchn (a partir da #5562).
