# Quem liga o assistente do CRM

Em **Administração → Módulos**, instale o Assistente do CRM. Só a administração da instalação com acesso completo pode salvar a ativação fora de uma sessão de suporte. A tela pede confirmação pelo botão **Salvar ativação**.

| Escolha | Empresa existente | Empresa nova |
| --- | --- | --- |
| Cada empresa decide (padrão) | Mantém a escolha da empresa | Começa desligado |
| Ligado por padrão para todas as empresas | Respeita a escolha da empresa. Sem escolha, começa ligado. | Disponível no passo do funil |
| Desligado para todas | Indisponível | Indisponível |

A escolha vale na próxima leitura. Recarregue abas abertas. Nos dois primeiros modos, quem administra a empresa pode ligar ou desligar o assistente em **Configurações → Organização**. Em **Recursos opcionais**, o botão de ajuste leva a essa tela. Somente **Desligado para todas** bloqueia a alteração pela empresa e mantém a preferência salva para quando o bloqueio terminar. Módulo ausente ou suspenso impede o acesso em todos os modos.

## Primeiro acesso

Quem administra a nova empresa pode conectar o próprio provedor no passo do funil ou continuar manualmente. A assinatura só aparece se a instalação já oferece essa opção. Ligar o assistente não cadastra credenciais, não compartilha custos e não amplia o papel de ninguém. O funil continua sujeito à revisão.

## Contrato

A chave de instalação `ASSISTENTE_CRM_ATIVACAO` em `platform_config` aceita `individual`, `todas` ou `desligado`. Ausência mantém o comportamento anterior. Erro de leitura ou valor desconhecido bloqueia o recurso. A ação confere o valor anterior também na escrita, registra `platform.modulo_updated`, invalida as telas e relê a chave. A preferência da empresa fica em `organizations.settings.assistente_do_crm.enabled`. Em `todas`, a ausência de preferência liga o assistente e um `false` explícito o mantém desligado. Em `individual`, só `true` o liga. A política da instalação não grava nas empresas.

## Conferência

O teste de integração em [ativacao-global.test.tsx](../../tests/unit/assistente-gerencial/ativacao-global.test.tsx) percorre o painel, a ação de servidor e o passo do funil com banco em memória e provedor ausente. Para conferir o comportamento, siga estes passos.

1. Desligue o assistente em uma empresa e deixe outra sem preferência salva. Selecione **Ligado por padrão para todas as empresas**. Somente a segunda deve começar com o assistente ligado.
2. Crie uma empresa e abra o funil. Confira que é possível conectar o provedor da empresa ou continuar manualmente.
3. Em Organização, ligue o assistente na primeira empresa e desligue na segunda. Confira os estados em Recursos opcionais e em IA → Provedores.
4. Selecione **Desligado para todas**. Confira que as duas ficam sem acesso e uma aba antiga não consegue alterar a preferência.
5. Volte a **Cada empresa decide**. A primeira continua ligada e a segunda, desligada. A empresa nova sem escolha volta ao padrão desligado.

Capturas em navegador isolado com dados e respostas de gravação simulados. Em Recursos opcionais, o padrão da instalação aparece ligado e o estado da empresa aparece desligado após a recusa.

![Painel em 1280 pixels](../../evidence/ativacao-do-assistente/admin-1280.png)

![Painel em 375 pixels](../../evidence/ativacao-do-assistente/admin-375.png)

![Preferência da empresa em 375 pixels](../../evidence/ativacao-do-assistente/recursos-375.png)

![Preferência da empresa em 1280 pixels](../../evidence/ativacao-do-assistente/recursos-1280.png)
