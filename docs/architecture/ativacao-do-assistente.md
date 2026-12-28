# Quem liga o assistente do CRM

Em **Administração → Módulos**, instale o Assistente do CRM. Só a administração da instalação com acesso completo pode salvar a ativação fora de uma sessão de suporte. A tela pede confirmação pelo botão **Salvar ativação**.

| Escolha | Empresa existente | Empresa nova |
| --- | --- | --- |
| Cada empresa decide (padrão) | Mantém a escolha da empresa | Começa desligado |
| Todas as empresas, inclusive as novas | Disponível mesmo se a empresa tinha desligado | Disponível no passo do funil |
| Desligado para todas | Indisponível | Indisponível |

A escolha vale na próxima leitura. Recarregue abas abertas. No modo global, a tela da organização informa quem controla a ativação. Voltar ao padrão restaura as escolhas individuais. Módulo ausente ou suspenso impede o acesso em todos os modos.

## Primeiro acesso

Quem administra a nova empresa pode conectar o próprio provedor no passo do funil ou continuar manualmente. A assinatura só aparece se a instalação já oferece essa opção. Ligar o assistente não cadastra credenciais, não compartilha custos e não amplia o papel de ninguém. O funil continua sujeito à revisão.

## Contrato

A chave de instalação `ASSISTENTE_CRM_ATIVACAO` em `platform_config` aceita `individual`, `todas` ou `desligado`. Ausência mantém o comportamento anterior. Erro de leitura ou valor desconhecido bloqueia o recurso. A ação confere o valor anterior também na escrita, registra `platform.modulo_updated`, invalida as telas e relê a chave. A configuração individual permanece em `organizations.settings`.

## Conferência

O teste de integração em [ativacao-global.test.tsx](../../tests/unit/assistente-gerencial/ativacao-global.test.tsx) percorre o painel, a ação de servidor e o passo do funil com banco em memória e provedor ausente. Para repetir, use uma empresa com a preferência desligada e outra ligada, escolha todas, crie uma terceira empresa e abra o funil. Depois desligue para todas e retorne à escolha individual. Confira as preferências originais.

Capturas do componente em navegador isolado, com a resposta de gravação simulada.

![Painel em 1280 pixels](../../evidence/ativacao-do-assistente/admin-1280.png)

![Painel em 375 pixels](../../evidence/ativacao-do-assistente/admin-375.png)
