---
impacto: nada_mudou
secao: corrigido
titulo: Atualização deixa de travar quando o banco tem tabela de um dono e função de outro
---

Numa instalação com Supabase próprio em que a conexão de schema
(`SUPABASE_DB_ADMIN_URL`) foi declarada depois de o banco já existir, o `public`
ficava com dono misturado: toda tabela criada pela atualização nascia do dono da
conexão de administração, enquanto as funções antigas continuavam do dono
anterior — `create or replace` não troca o dono. A partir daí a atualização
podia falhar com `must be owner of table …` ao reaplicar o módulo `financeiro`,
o módulo era suspenso sem aviso e, das versões recentes em diante, a conferência
de módulos passava a barrar toda atualização.

A atualização agora alinha o dono das tabelas, views e sequências de `public` ao
dono que o schema já tinha antes de a conexão de administração entrar — o dono
da maioria das tabelas. É uma varredura idempotente, que roda antes de
reaprovisionar os módulos e de novo no fim: numa instalação já quebrada, a
próxima atualização conserta o que ficou divergente e reativa o módulo suspenso;
numa instalação sadia ela não move nada.

Não é preciso fazer nada além de rodar a atualização. O dono das funções não é
alterado — alinhar a tabela basta —, e se a conexão usada não tiver poder para
mover alguma relação, a atualização termina e diz no log quais ficaram como
estavam, em vez de parar no meio.

Contribuição de @webtecnica, a partir da issue #5537.
