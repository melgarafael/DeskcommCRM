# O app próprio da Meta, para cada cliente conectar o número oficial

Para quem administra uma instalação com vários clientes e quer que cada um conecte o número oficial no próprio app da Meta, sem passar por um parceiro.

O caminho padrão continua sendo colar o token. Este guia é a exceção, para quem já é Tech Provider. A tela existe em Admin › API Oficial (Meta), no quadro "Conexão pelo Facebook (Embedded Signup)". Sem os três campos preenchidos, o botão "Conectar com o Facebook" não aparece.

A Meta descreve o começo em [Get Started for Tech Providers](https://developers.facebook.com/docs/whatsapp/solution-providers/get-started-for-tech-providers) e a janela em [Embedded Signup](https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation).

## O que este caminho exige

| Passo | Onde | Para quê |
|---|---|---|
| Criar o app | painel da Meta | um app da instalação, não um por cliente |
| Verificar a empresa | Business Verification | a Meta só libera o app de quem a empresa foi conferida |
| App Review | Advanced Access de `whatsapp_business_management` e `whatsapp_business_messaging` | sem as duas, o teto é baixo e o cliente não entra |
| Liberar o domínio | Login do Facebook para Empresas | a janela só abre no domínio cadastrado da instalação |
| Criar a configuração | a mesma área, configuração do WhatsApp Embedded Signup | daqui sai o Configuration ID |
| Preencher a tela | Admin › API Oficial (Meta) | App ID, Configuration ID e a chave secreta |
| Testar | Conexões › API Oficial | o cliente escolhe o número na janela da Meta |

Ninguém vira Tech Provider por causa do botão. Quem não passou por estes passos continua colando o token.

## Preencher a tela

1. Em Configurações do app › Básico, copie o App ID e a chave secreta.
2. Em Login do Facebook para Empresas › Configurações, copie o Configuration ID da configuração do WhatsApp Embedded Signup.
3. No Admin, salve a chave secreta no primeiro quadro. Na primeira vez, o sistema cria o token de verificação; copie-o antes de sair da página.
4. No quadro "Conexão pelo Facebook (Embedded Signup)", salve o App ID e o Configuration ID.
5. Em Conexões › API Oficial, o botão "Conectar com o Facebook" aparece. Cada cliente autoriza a própria conta e escolhe o número na janela da Meta, sem copiar token.

O servidor troca o código que a janela devolve pelo token e grava o canal pelo mesmo caminho do token colado.

## O prazo do token

A configuração do Embedded Signup escolhe o prazo do token. O modelo pronto da Meta vale **60 dias**. Quando esse token vence, o CRM deixa de conseguir enviar pelo número e de baixar a mídia que chega, até a empresa conectar de novo pela mesma janela. A chegada pelo webhook não depende desse token: o CRM a confere pela chave secreta do app.

Quem precisa de um prazo maior escolhe outro modelo na configuração da Meta, antes de preencher o Configuration ID. O CRM não renova esse token sozinho.
