// Correspondência conservadora de produtos entre lojas e fontes.
import { normalizar } from './normalize.js';

const IGNORAR = new Set(
  'de da do das dos e em no na nos nas para por com sem oferta ofertas promocao promocional desconto cupom frete gratis original novo nova usado usada lacrado lacrada unidade unidades produto produtos'.split(' '),
);

function tokensProduto(titulo) {
  return [...new Set(normalizar(titulo).split(' ').filter((t) => t.length > 1 && !IGNORAR.has(t)))];
}

function ancoras(tokens) {
  return tokens.filter((t) => /\d/.test(t));
}

function capacidades(tokens) {
  return tokens.filter((t) => /^\d+(?:gb|tb|mb)$/.test(t));
}

/**
 * Compara títulos com critérios intencionalmente conservadores.
 * Exige forte sobreposição de palavras e, quando disponível, um identificador numérico
 * em comum. Capacidades diferentes (ex.: 1TB vs 2TB) nunca são tratadas como o mesmo item.
 */
export function produtosEquivalentes(a, b) {
  const ta = tokensProduto(a.titulo_norm || a.titulo || '');
  const tb = tokensProduto(b.titulo_norm || b.titulo || '');
  if (ta.length < 2 || tb.length < 2) return false;

  const sa = new Set(ta);
  const sb = new Set(tb);
  const comuns = ta.filter((t) => sb.has(t));
  const menor = Math.min(sa.size, sb.size);
  const sobreposicao = comuns.length / menor;
  const jaccard = comuns.length / (sa.size + sb.size - comuns.length);

  if (comuns.length < 2 || sobreposicao < 0.75 || jaccard < 0.5) return false;

  const aa = ancoras(ta);
  const ab = ancoras(tb);
  if (aa.length && ab.length) {
    const anchorsComuns = aa.filter((t) => ab.includes(t));
    if (!anchorsComuns.length || anchorsComuns.length / Math.min(aa.length, ab.length) < 0.5) return false;
  } else if (jaccard < 0.72) {
    // Sem números/modelos, só aceitamos títulos quase idênticos.
    return false;
  }

  const ca = capacidades(ta);
  const cb = capacidades(tb);
  if (ca.length && cb.length && !ca.some((t) => cb.includes(t))) return false;

  return true;
}

/** Índice invertido para evitar comparar cada oferta com todo o histórico. */
export function criarIndiceProdutos(ofertas) {
  const indice = new Map();
  for (const oferta of ofertas) {
    if (!oferta || oferta.preco == null) continue;
    const tokens = tokensProduto(oferta.titulo_norm || oferta.titulo || '');
    for (const token of tokens) {
      if (!indice.has(token)) indice.set(token, []);
      indice.get(token).push(oferta);
    }
  }
  return indice;
}

/** Retorna apenas anúncios que parecem representar o mesmo modelo/produto. */
export function buscarComparaveisProduto(item, indice) {
  const tokens = tokensProduto(item.titulo_norm || item.titulo || '');
  const aa = ancoras(tokens);
  const chaves = aa.length ? aa : tokens;
  const candidatos = new Set();

  for (const chave of chaves) {
    for (const oferta of indice.get(chave) || []) candidatos.add(oferta);
  }

  return [...candidatos].filter((oferta) => oferta.id !== item.id && produtosEquivalentes(item, oferta));
}
