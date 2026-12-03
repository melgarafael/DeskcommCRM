---
impacto: nada_mudou
secao: corrigido
titulo: A atualização baixa as imagens da versão nova antes de parar o CRM
---

Ao atualizar, o CRM ficava cerca de três minutos fora do ar, e quase todo esse
tempo era download. A atualização parava o sistema para mexer no banco e só
depois baixava as imagens da versão nova.

Agora as imagens descem com o CRM ainda atendendo. A parada fica só para o banco
e o reinício, que sobe imagens que já estão no servidor. Se a imagem do app não
descer e o registro de imagens não responder, a atualização para ali mesmo: o CRM
segue no ar na versão de antes e o código volta para ela. Antes, ela parava
tudo para só então descobrir.

Quem usa uma imagem do WhatsApp (WAHA) feita no próprio servidor também deixa de
ver o download falhar em toda atualização. Quem segue uma versão móvel do WAHA
(sem número de versão, como `devlikeapro/waha`) continua recebendo o WAHA novo a
cada atualização, sem editar o `.env`.

A ordem nova vale a partir da atualização seguinte à que instalar esta versão,
porque cada atualização roda o roteiro da versão de onde ela sai. A correção do
WAHA feito no próprio servidor já vale nesta; quem segue uma versão móvel do WAHA
recebe a dele de novo a partir da atualização seguinte.

Contribuição de @Jutaosorio, a partir da issue #5580.
