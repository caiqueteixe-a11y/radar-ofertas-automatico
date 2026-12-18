// Mercado Livre: busca anúncios ativos da loja brasileira (site MLB) pela API oficial.
// O OAuth usa refresh token rotativo; o cache é criptografado e versionado em data/.
// Segredos necessários: MERCADOLIVRE_APP_ID, MERCADOLIVRE_CLIENT_SECRET,
// MERCADOLIVRE_REFRESH_TOKEN (primeira autorização) e MERCADOLIVRE_TOKEN_KEY.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { baixar, unicas, log } from '../util.js';
import { precoBR, produtoUsado } from '../normalize.js';

export const nome = 'mercadolivre';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIRETORIO_DADOS = path.resolve(process.env.RADAR_DADOS || path.join(RAIZ, 'data'));
const ARQUIVO_TOKEN = path.join(DIRETORIO_DADOS, 'mercadolivre-token.enc.json');
const API = 'https://api.mercadolibre.com';
const SITE_ID = 'MLB';

function chaveCriptografia() {
  const segredo = process.env.MERCADOLIVRE_TOKEN_KEY || '';
  if (!segredo) throw new Error('falta configurar o Secret MERCADOLIVRE_TOKEN_KEY');
  return crypto.createHash('sha256').update(segredo, 'utf8').digest();
}

function lerTokenSalvo() {
  if (!fs.existsSync(ARQUIVO_TOKEN)) return null;
  const chave = chaveCriptografia();
  const arquivo = JSON.parse(fs.readFileSync(ARQUIVO_TOKEN, 'utf8'));
  const decifrar = crypto.createDecipheriv('aes-256-gcm', chave, Buffer.from(arquivo.iv, 'base64'));
  decifrar.setAuthTag(Buffer.from(arquivo.tag, 'base64'));
  const texto = Buffer.concat([
    decifrar.update(Buffer.from(arquivo.conteudo, 'base64')),
    decifrar.final(),
  ]).toString('utf8');
  return JSON.parse(texto);
}

function salvarTokenSalvo(tokens) {
  const chave = chaveCriptografia();
  const iv = crypto.randomBytes(12);
  const cifrar = crypto.createCipheriv('aes-256-gcm', chave, iv);
  const conteudo = Buffer.concat([
    cifrar.update(JSON.stringify(tokens), 'utf8'),
    cifrar.final(),
  ]);
  const arquivo = {
    versao: 1,
    iv: iv.toString('base64'),
    tag: cifrar.getAuthTag().toString('base64'),
    conteudo: conteudo.toString('base64'),
  };
  fs.mkdirSync(DIRETORIO_DADOS, { recursive: true });
  const temporario = ARQUIVO_TOKEN + '.tmp';
  fs.writeFileSync(temporario, JSON.stringify(arquivo) + '\n', { mode: 0o600 });
  fs.renameSync(temporario, ARQUIVO_TOKEN);
}

/** Renova o OAuth somente quando necessário; o Mercado Livre troca o refresh token a cada uso. */
async function obterAccessToken({ forcar = false } = {}) {
  const salvos = lerTokenSalvo();
  if (!forcar && salvos?.access_token && salvos.expires_at > Date.now() + 90_000) {
    return salvos.access_token;
  }

  const clientId = process.env.MERCADOLIVRE_APP_ID || '';
  const clientSecret = process.env.MERCADOLIVRE_CLIENT_SECRET || '';
  const refreshToken = salvos?.refresh_token || process.env.MERCADOLIVRE_REFRESH_TOKEN || '';
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Mercado Livre ainda não autorizado. Configure os Secrets MERCADOLIVRE_APP_ID, MERCADOLIVRE_CLIENT_SECRET, MERCADOLIVRE_REFRESH_TOKEN e MERCADOLIVRE_TOKEN_KEY.',
    );
  }

  const corpo = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  const resposta = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: corpo,
  });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok || !dados.access_token || !dados.refresh_token) {
    const motivo = dados.error_description || dados.message || `HTTP ${resposta.status}`;
    throw new Error(`não foi possível renovar a autorização do Mercado Livre (${motivo}).`);
  }

  const novosTokens = {
    access_token: dados.access_token,
    refresh_token: dados.refresh_token,
    expires_at: Date.now() + Number(dados.expires_in || 21600) * 1000,
  };
  salvarTokenSalvo(novosTokens);
  return novosTokens.access_token;
}

export function mapear(item) {
  if (!item?.id || !item?.title) return null;
  const preco = precoBR(item.price);
  const informadoAntes = precoBR(item.original_price);
  const antigo = informadoAntes && preco && informadoAntes > preco ? informadoAntes : null;
  const desconto = antigo && preco ? Math.round((1 - preco / antigo) * 100) : null;
  const vendedor = item.seller?.nickname || item.official_store_name || 'Vendedor do Mercado Livre';

  return {
    fonte: nome,
    fonte_id: String(item.id),
    titulo: String(item.title).trim(),
    condicao: item.condition || null,
    preco,
    preco_antigo: antigo,
    desconto_pct: desconto,
    loja: `Mercado Livre — ${vendedor}`,
    url: item.permalink || `https://www.mercadolivre.com.br/p/${item.id}`,
    imagem: item.thumbnail || item.secure_thumbnail || null,
    temperatura: 0,
    publicado_em: item.start_time || item.last_updated || null,
    ativa: true,
    disponivel: Number(item.available_quantity ?? 1) > 0,
  };
}

const anuncioElegivel = (o) => o?.titulo && o.preco && o.disponivel && !produtoUsado(o);

async function pesquisar(termo, limite = 50) {
  const token = await obterAccessToken();
  const url = new URL(`${API}/sites/${SITE_ID}/search`);
  url.searchParams.set('q', termo);
  url.searchParams.set('limit', String(Math.min(50, Math.max(1, Number(limite) || 50))));
  url.searchParams.set('sort', 'start_time_desc');

  const consultar = (accessToken) =>
    baixar(url.toString(), {
      tipo: 'json',
      headers: { authorization: `Bearer ${accessToken}` },
    });

  try {
    const dados = await consultar(token);
    return (dados.results || []).map(mapear).filter(anuncioElegivel);
  } catch (erro) {
    if (!/HTTP 401/.test(erro.message)) throw erro;
    const tokenAtualizado = await obterAccessToken({ forcar: true });
    const dados = await consultar(tokenAtualizado);
    return (dados.results || []).map(mapear).filter(anuncioElegivel);
  }
}

/** Varre os termos configurados; cada termo consulta até 50 anúncios ativos. */
export async function varrer({
  termos = ['notebook', 'smartphone', 'smart tv', 'geladeira', 'air fryer'],
  resultados_por_termo = 50,
} = {}) {
  const listaTermos = [...new Set((Array.isArray(termos) ? termos : [termos]).map(String).map((t) => t.trim()).filter(Boolean))];
  if (!listaTermos.length) return [];

  const out = [];
  const erros = [];
  for (const termo of listaTermos) {
    try {
      out.push(...(await pesquisar(termo, resultados_por_termo)));
    } catch (erro) {
      erros.push(`${termo}: ${erro.message}`);
      log(`⚠️ Mercado Livre (${termo}): ${erro.message}`);
      // Falha em uma busca não impede os demais termos de serem consultados.
      if (/não foi possível renovar|ainda não autorizado|MERCADOLIVRE_TOKEN_KEY/.test(erro.message)) break;
    }
  }
  if (!out.length && erros.length) throw new Error(erros.join(' | '));
  return unicas(out);
}

export async function buscar(termo) {
  const consulta = String(termo || '').trim();
  if (!consulta) return [];
  return unicas(await pesquisar(consulta, 50));
}
