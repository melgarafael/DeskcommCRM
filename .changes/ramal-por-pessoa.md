---
impacto: capacidade_nova
secao: adicionado
titulo: Cada pessoa atende e liga pelo CRM com o próprio ramal do PABX
---

Empresa que já tem PABX pode usar o CRM como telefone. Cada pessoa cadastra o próprio ramal em Perfil › Meu ramal, ou o administrador preenche os da equipe em Configurações › Trunk SIP, e passa a atender e ligar pelo navegador, com a ficha do contato na tela e a ligação no histórico. Só toca para quem está com o CRM aberto. Em cada ramal dá para escolher quem atende: só a pessoa, a pessoa primeiro e depois a IA, a IA primeiro (triagem) e depois a pessoa, ou só a IA, com o agente de voz que quiser. O que a IA pergunta na triagem está nas instruções do agente, e o editor dele traz modelos prontos para começar; se a pessoa não atender, a ligação volta para a IA com a conversa. Em "Só a pessoa", o ramal sai do PABX quando ela fecha o CRM. A senha do ramal fica cifrada no servidor e não vai para o navegador.

Em Conexões › Telefonia, "Time humano" passa a tocar na equipe seguindo a Distribuição de atendimento, e em "IA, depois time humano" a IA passa a ligação para uma pessoa quando o cliente pede.

O recurso vem desligado. Para usar, é preciso ter a telefonia (Asterisk) instalada, ligar "Ramal por pessoa" em Administração › Sistema e seguir docs/runbooks/ramal-por-pessoa.md. Sem isso, nada muda.
