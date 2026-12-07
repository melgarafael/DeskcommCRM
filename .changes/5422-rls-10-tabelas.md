---
impacto: nada_mudou
secao: corrigido
titulo: As dez últimas tabelas do RLS deixam de pagar a regra de escrita na leitura
---

As dez tabelas que ainda guardavam a escrita numa policy única `for all` — vínculo da versão do agente ao número, regra de automação, apresentação do produto, conexão de banco externo, proposta de campo, grupo e resposta rápida, modelo de proposta, chamada de voz e trunk SIP — passam a ter uma policy por comando. `for all` vale também para SELECT, então toda leitura dessas tabelas somava, por OR, a condição de escrita (com o papel mínimo e, em duas delas, o poder de plataforma `_full`) ao filtro da tela. A condição de escrita é exatamente a mesma de antes, agora em INSERT, UPDATE e DELETE separados; a leitura continua com a policy de SELECT que já existia, sem alteração. Nenhuma tabela ganha escrita que não tinha: quem precisava de `admin`, `manager` ou `agent` continua precisando, e as rotas de plataforma seguem exigindo o poder `_full`.
