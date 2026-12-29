#!/usr/bin/env node
/**
 * Sonda de contrato do canal FZAP (Task 12 do plano do canal FZAP).
 *
 * Faz apenas leituras e uma chamada idempotente de conexão contra uma instância
 * FZAP real, grava a resposta redigida em `/tmp/fzap-sonda/<timestamp>.json`.
 * Não substitui a medição humana: o operador ainda precisa medir webhook,
 * mídia, recibos, códigos de erro e prova visual conforme o brief da Task 12.
 *
 * Uso:
 *   FZAP_BASE_URL=https://fzap.exemplo.com FZAP_ADMIN_TOKEN=... \
 *   FZAP_INSTANCE_TOKEN=... FZAP_INSTANCE_ID=demo \
 *   node scripts/fzap-sonda-contrato.mjs
 *
 * NUNCA imprime headers de autenticação nem valores de token/secret/authorization
 * em nada que apareça no terminal ou no arquivo gravado.
 */
import { mkdirSync, writeFileSync } from "node:fs";

const base = (process.env.FZAP_BASE_URL ?? "").trim().replace(/\/+$/, "");
const admin = (process.env.FZAP_ADMIN_TOKEN ?? "").trim();
const instance = (process.env.FZAP_INSTANCE_TOKEN ?? "").trim();
if (!base) throw new Error("FZAP_BASE_URL obrigatório");

const SEGREDOS = [admin, instance].filter((v) => v.length > 0);
const CABECALHOS_SENSIVEIS =
  /^(token|secret|authorization|proxy-authorization|cookie|set-cookie|x-fzap-secret|x-api-key|api-key)$/i;

/** Substitui qualquer ocorrência literal dos valores de token conhecidos. */
function redigirTexto(texto) {
  if (typeof texto !== "string") return texto;
  let saida = texto;
  for (const segredo of SEGREDOS) {
    if (segredo.length >= 4) saida = saida.split(segredo).join("[redigido]");
  }
  return saida;
}

/**
 * Redige recursivamente chaves sensíveis e literais de token em strings.
 * Também cobre arrays e objetos aninhados.
 */
function redigir(valor) {
  if (typeof valor === "string") return redigirTexto(valor);
  if (!valor || typeof valor !== "object") return valor;
  if (Array.isArray(valor)) return valor.map(redigir);
  return Object.fromEntries(
    Object.entries(valor).map(([k, v]) => {
      if (CABECALHOS_SENSIVEIS.test(k)) return [k, "[redigido]"];
      return [k, redigir(v)];
    }),
  );
}

function redigirHeaders(headers) {
  const saida = {};
  for (const [k, v] of headers.entries()) {
    saida[k] = CABECALHOS_SENSIVEIS.test(k) ? "[redigido]" : redigirTexto(String(v));
  }
  return saida;
}

/**
 * Cabeçalho de autenticação vai apenas para o fetch; nunca é incluído no
 * objeto gravado nem logado.
 */
async function req(label, path, init = {}, auth = "instance") {
  const headers = { Accept: "application/json", ...(init.headers ?? {}) };
  if (auth === "instance" && instance) headers.token = instance;
  if (auth === "admin" && admin) headers.Authorization = admin;
  try {
    const res = await fetch(`${base}${path}`, { ...init, headers, redirect: "manual" });
    const texto = await res.text();
    let corpo = null;
    try {
      corpo = JSON.parse(texto);
    } catch {
      corpo = texto.slice(0, 2000);
    }
    return {
      label,
      metodo: init.method ?? "GET",
      path,
      status: res.status,
      headers: redigirHeaders(res.headers),
      body: redigir(corpo),
    };
  } catch (erro) {
    return {
      label,
      metodo: init.method ?? "GET",
      path,
      erro: redigirTexto(erro instanceof Error ? erro.message : String(erro)),
    };
  }
}

const out = [];
if (instance) {
  out.push(await req("session/status", "/session/status"));
  out.push(
    await req("session/connect", "/session/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ immediate: true }),
    }),
  );
  out.push(await req("webhook/list", "/webhook"));
}
if (admin) out.push(await req("admin/users(limit only GET)", "/admin/users", {}, "admin"));

mkdirSync("/tmp/fzap-sonda", { recursive: true });
const arquivo = `/tmp/fzap-sonda/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(arquivo, JSON.stringify(out, null, 2));
console.info("sonda gravada em", arquivo, "itens:", out.length);
if (!instance && !admin) {
  console.info("aviso: nenhum FZAP_INSTANCE_TOKEN nem FZAP_ADMIN_TOKEN informado; nada foi medido");
}
