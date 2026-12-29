# Teste grátis pelo seu site, sem cartão

O seu site tem um formulário, a pessoa preenche e a conta dela nasce na sua instalação, em teste
grátis e **sem pedir cartão**. Ela recebe um e-mail para criar a senha, entra e cai no assistente
que conecta o WhatsApp e monta o atendente. Quando o teste acaba, o sistema convida a assinar e,
sem pagamento, bloqueia.

## Antes de começar

- A [cobrança](cobranca.md) ligada, com um **plano padrão**: é nele que a conta nasce, com os dias de
  teste desse plano.
- O **e-mail da instalação** funcionando (`/admin`, Testar conexão). Sem ele a conta nasce, mas a
  pessoa não recebe o link; ela ainda entra por **Esqueci minha senha** quando o e-mail voltar.
- Um **teto de IA no teste grátis** no plano (abaixo). Sem cartão, qualquer pessoa testa às custas da
  sua chave de IA.
- Quem cuide do seu site: o formulário fala com o CRM **do servidor do site**, nunca do navegador.

## 1. Ligar a porta

Ela nasce desligada. No `.env` da instalação, defina `TENANT_PROVISIONING_SECRET` com 32 caracteres ou
mais (`openssl rand -hex 32`) e recrie o contêiner do app. O mesmo valor vai para o servidor do seu site,
como segredo. Quem o tem cria empresas na sua instalação: não o ponha no código da página nem o mande
por mensagem.

A porta funciona com o cadastro aberto ou em **só por convite**.

## 2. O pedido do site

```http
POST https://SEU-DOMINIO/api/v1/tenants/provision
Authorization: Bearer <TENANT_PROVISIONING_SECRET>
Content-Type: application/json

{
  "integration": "meu-site",
  "external_id": "5215500000000",
  "organization_name": "Loja da Ana",
  "owner_name": "Ana Souza",
  "owner_email": "ana@exemplo.com",
  "access_email": true,
  "locale": "es",
  "timezone": "America/Mexico_City",
  "country": "MX",
  "client_ip": "203.0.113.7"
}
```

| Campo | O que saber |
|---|---|
| `integration` | O nome do seu formulário, sempre o mesmo. Letras minúsculas, números e hífen |
| `external_id` | O que identifica a pessoa. Com o número de WhatsApp aqui, cada número ganha **um** teste |
| `access_email` | `true` é o que faz a pessoa receber o link de criar a senha. Sem ele, a rota é a de integração entre sistemas e devolve uma chave de API |
| `access_link` | Opcional. `true` devolve em `access_link` o link de criar a senha, para o seu site mostrar um botão. Só na criação da conta, nunca numa repetição |
| `locale`, `timezone`, `country` | Opcionais. Com que idioma, fuso e moeda a empresa nasce |
| `client_ip` | Opcional, e recomendado: o IP de quem preencheu. Limita a 5 pedidos por hora |

| Resposta | O que mostrar |
|---|---|
| `201` | A conta nasceu. `trial_ends_at` diz até quando vai o teste; `access_email_sent: true`, que o e-mail saiu |
| `200` | Esse `external_id` já tinha conta (`replay: true`). O link foi mandado de novo, sempre para o e-mail **registrado**, nunca para o digitado agora |
| `409 owner_email_ja_tem_conta` | O e-mail já tem conta. Mostre o link de entrar e o de **Esqueci minha senha** |
| `409 plano_obrigatorio` | Falta o plano padrão |
| `429` | Pedidos demais desse IP |

Guarde os dados da pessoa **mesmo quando a conta não nasce**: é com eles que você a procura.

**A entrada é pelo e-mail, a não ser que você peça o botão.** Muita gente preenche o formulário e não abre
o e-mail. Com `access_link`, a página de obrigado mostra **Criar minha senha** e a pessoa segue ali mesmo.
O preço: o e-mail foi só digitado, e quem o errou entra numa conta ligada a um endereço que não é seu. O
dono do endereço a retoma por **Esqueci minha senha**, que troca a senha. Se isso não serve ao seu caso,
não peça `access_link`: a entrada fica só pelo link que chega na caixa da pessoa.

O link do primeiro acesso, no botão e no e-mail, vale 30 dias e deixa de funcionar quando a senha é
criada. Quem não o encontrou recebe outro pelo painel: em **Tenants**, na empresa, a lista de membros tem
**Reenviar acesso por e-mail** e **Copiar link de acesso**, para mandar por outro canal.

## 3. O teto de IA no teste

Em `/admin/cobranca`, aba **Planos**, o campo **Teto de IA no teste grátis (US$)** limita o gasto de IA
de quem está em teste **e ainda não assinou**. No teto, a IA para de responder e as mensagens continuam
chegando, como no teto do plano. Quem assina antes do fim passa na hora para o teto do plano. Vazio, o
teste usa o teto do plano inteiro.

Para escolher o número: clientes por dia × dias de teste × custo de IA por conversa. Com 30 por dia, 14
dias e US$ 0,03 por conversa, são US$ 12,60.

## 4. O que a pessoa vê no fim do teste

| Quando | O que acontece |
|---|---|
| Últimos 7 dias | Faixa no topo do sistema, para quem administra a empresa |
| 3 dias antes | E-mail, e um aviso que abre na tela uma vez por dia com **Ativar meu plano** |
| O teste acaba | Último aviso por e-mail. O aviso na tela passa a dizer que o teste acabou |
| Cerca de 48 h depois do último aviso | A empresa é suspensa: a IA cala, o acesso é bloqueado e a tela oferece só pagar. Os dados ficam guardados |
| Pagou | Volta na hora |

## Para não ser surpresa

- **Teste sem cartão atrai mais gente e converte menos.** Acompanhe quem chega a conectar o WhatsApp:
  é ali que a maioria para, e uma mensagem sua no primeiro dia faz diferença.
- **Uma pessoa com dois números e dois e-mails ganha dois testes.** O teto de IA é o que limita o
  prejuízo.
