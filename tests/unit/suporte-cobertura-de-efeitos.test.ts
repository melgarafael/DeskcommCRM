import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

import { emBarraNormal } from "./helpers/caminho";
// A varredura devolve SEMPRE barra normal. Sem isto, no Windows ela devolvia
// `app\api\v1\...` e os dois `it` abaixo erravam em direções opostas: o
// `endsWith("/route.ts")` do primeiro casava ZERO arquivos (253 rotas passavam
// sem inspeção, e o gate ficava verde sem ter olhado nada), e o
// `p.split("/").at(-1)` do segundo devolvia o caminho inteiro, então as três
// exceções declaradas no `Set` de `exceptions` nunca casavam e os três arquivos
// justificados viravam acusação. No CI (Linux) passava, que é o que manteve o
// defeito vivo até aqui.
function files(dir:string):string[]{return readdirSync(dir,{withFileTypes:true}).flatMap(item=>item.isDirectory()?files(join(dir,item.name)):[join(dir,item.name)]).map(emBarraNormal);}

function mensagemDaGuardaDeSuporte(uncovered: string[]): string {
 return [
  "Handlers mutantes de app/api/v1 sem requireSupportWrite():",
  ...uncovered.map(path => `  - ${path}`),
  "",
  "requireSupportWrite() é a guarda de EFEITO do acompanhamento administrativo: bloqueia escrita em support_readonly e não substitui requireRole/RBAC/MFA.",
  "Chame a guarda antes do efeito e antes de usar service role. Implementação: lib/impersonate/support.ts.",
  "Para um exemplo real, procure por requireSupportWrite( em app/api/v1/. Rotas de infraestrutura só ficam fora quando a exceção está explícita neste gate.",
 ].join("\n");
}

it("a falha do gate ensina como corrigir requireSupportWrite",()=>{
 const message=mensagemDaGuardaDeSuporte(["app/api/v1/exemplo/route.ts:POST"]);
 expect(message).toContain("app/api/v1/exemplo/route.ts:POST");
 expect(message).toContain("guarda de EFEITO");
 expect(message).toContain("support_readonly");
 expect(message).toContain("não substitui requireRole/RBAC/MFA");
 expect(message).toContain("lib/impersonate/support.ts");
});

// Controle positivo: sem ele, uma varredura quebrada devolve zero arquivos e
// zero é indistinguível de "está tudo em ordem" — foi assim que o separador de
// caminho passou despercebido. Mesma doutrina de `helpers/varrer-codigo.ts`.
it("a varredura enxerga os handlers e as actions que ela diz cobrir",()=>{
 expect(files("app/api/v1").filter(p=>p.endsWith("/route.ts")).length).toBeGreaterThan(100);
 expect(files("app/actions").filter(p=>!p.endsWith(".test.ts")).length).toBeGreaterThan(10);
});
it("todo handler mutante do app declara guarda de suporte ou é infraestrutura identificada",()=>{
 const uncovered:string[]=[];
 for(const path of files("app/api/v1").filter(p=>p.endsWith("/route.ts"))){
  if(/app\/api\/v1\/(cron|webhooks)\//.test(path)||path==="app/api/v1/system/agent/route.ts")continue; // segredo de máquina, sem actor/session cookie
  // Provisionamento por sistema externo: Bearer do segredo da INSTALAÇÃO
  // (TENANT_PROVISIONING_SECRET), sem cookie nem ator — a mesma natureza das
  // linhas acima. Não há sessão de suporte para a guarda ler; chamá-la aqui
  // seria um no-op que devolve 503 quando o GoTrue oscila.
  if(path==="app/api/v1/tenants/provision/route.ts")continue;
  // Encerrar delegação só revoga a própria sessão, validada por auth.uid/session_id
  // no RPC. Precisa funcionar mesmo depois da revogação da agência.
  if(path==="app/api/v1/agencia/sessao/encerrar/route.ts")continue;
  // O chat no site (spec 36, F1): as duas POST que o VISITANTE chama não têm sessão de
  // quem administra; quem autoriza é a chave pública e o token de visitante, conferidos
  // dentro da rota. O acompanhamento de suporte nunca age por elas. Só estas duas: a
  // rota de quem administra o canal continua exigindo a guarda.
  if(/^app\/api\/v1\/webchat\/(sessao|mensagens)\/route\.ts$/.test(path))continue;
  // Busca do token do módulo `connected` (spec 33, F2): quem chama é o servidor do módulo, autenticado
  // pela assinatura do segredo da instalação, sem cookie nem ator — a guarda não teria sessão para ler.
  if(path==="app/api/v1/extensions/token/route.ts")continue;
  // O webhook da hotelaria (módulo opcional): quem chama é o sistema do hotel (PMS),
  // autenticado pela assinatura ou pelo segredo da propriedade, sem cookie nem ator —
  // a mesma natureza de `webhooks/`. A API de reservas, que aceita sessão, tem a guarda.
  if(path==="app/api/v1/hotelaria/entrada/[token]/route.ts")continue;
  // O executor dos Trabalhadores (módulo opcional): quem chama é o contêiner, com o segredo próprio dele
  // conferido em tempo constante por `abrirPortaDoExecutor`, sem cookie nem ator.
  if(/^app\/api\/v1\/trabalhadores\/executor\//.test(path))continue;
  if(path.includes("/impersonate"))continue; // início/fim autenticam a posse e têm contrato próprio
  const source=ts.createSourceFile(path,readFileSync(path,"utf8"),ts.ScriptTarget.Latest,true);
  // DUAS FORMAS de exportar um handler, e o gate precisa das duas. A varredura
  // só enxergava `export async function POST`; `export const PATCH = async () => {}`
  // é igualmente válida para o App Router e passava sem guarda NENHUMA, com o
  // gate verde. Para a forma `const`, o texto medido é a declaração inteira
  // (não só o corpo) — assim um wrapper `export const POST = comX(async () => …)`
  // também é lido. Indireção opaca (`export const POST = handle;`) cai como
  // descoberta de propósito: o gate não enxerga o corpo, e falhar fechado aqui
  // custa uma justificativa, enquanto falhar aberto custa uma rota sem guarda.
  const trechos:Array<[string,string]>=[];
  for(const node of source.statements){
   if(ts.isFunctionDeclaration(node)&&node.name&&node.body&&["POST","PUT","PATCH","DELETE"].includes(node.name.text))
    trechos.push([node.name.text,node.body.getText(source)]);
   if(ts.isVariableStatement(node))for(const decl of node.declarationList.declarations)
    if(ts.isIdentifier(decl.name)&&["POST","PUT","PATCH","DELETE"].includes(decl.name.text)&&decl.initializer)
     trechos.push([decl.name.text,decl.getText(source)]);
  }
  for(const [nome,texto] of trechos)
   if(!texto.includes("requireSupportWrite(")&&!texto.includes("methodNotAllowed("))uncovered.push(`${path}:${nome}`);
 }
 expect(uncovered, mensagemDaGuardaDeSuporte(uncovered)).toEqual([]);
});
it("Server Actions que resolvem tenant declaram efeito ou uma exceção pessoal/transição",()=>{
 const exceptions=new Set(["updateProfile.ts","trocarIdioma.ts","recoverOrganization.ts"]); // preferências próprias e recuperação sem org
 const uncovered=files("app/actions").filter(p=>!p.endsWith(".test.ts")&&!exceptions.has(p.split("/").at(-1)!)).filter(p=>{
  const text=readFileSync(p,"utf8");return /await resolveActiveOrg\(/.test(text)&&!text.includes("supportWriteError(");
 });expect(uncovered).toEqual([]);
});
