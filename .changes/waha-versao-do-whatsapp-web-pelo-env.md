---
impacto: capacidade_nova
secao: adicionado
titulo: A versão do WhatsApp Web que o WAHA anuncia pode ser trocada pelo .env, sem editar o compose
---

Em 1º de dezembro de 2026 o WhatsApp passou a recusar a versão do WhatsApp Web
que vem embutida na imagem do WAHA usada pelo CRM. O sintoma é a conexão do
número parada em falha ("Connection Failure", 405 `client_too_old`), sem QR
para ler. A imagem do WAHA já aceitava uma versão mais nova por variável de
ambiente, mas o compose não a repassava, e o único jeito de consertar era
editar o arquivo na mão, coisa que a próxima atualização desfaz.

Agora o `.env` tem duas variáveis novas: `WAHA_NOWEB_WA_VERSION` e
`WAHA_NOWEB_WA_VERSION_FORCE`. Vazia, a primeira vale `auto-web`: o WAHA busca
sozinho a versão atual do WhatsApp Web ao ligar (ver a nota do WAHA 2026.10.1
nesta mesma versão). Quem usa uma imagem do WAHA anterior à 2026.8.1, que não
entende `auto-web`, pode fixar a versão: abra https://web.whatsapp.com/sw.js,
copie o número de `client_revision` e ponha
`WAHA_NOWEB_WA_VERSION=2.3000.<esse número>` no `.env`. Depois recrie só o
contêiner do WAHA, com os mesmos arquivos de compose que você usa no `up -d` de
sempre. O WAHA só usa o valor se ele for mais novo que o embutido; `true` em
`WAHA_NOWEB_WA_VERSION_FORCE` força o uso mesmo assim.

Contribuição de @lebaneseforas-byte.
