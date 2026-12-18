// Regras que decidem o que é "anormalmente barato".
//  vigia     : com preco_max, respeita o teto definido; sem teto, exige a queda mínima
//              configurada em vigia_queda_minima_pct em relação à mediana histórica.
//  historico : a MESMA oferta/produto já foi vista mais cara (ex.: produto da KaBuM caiu).
//  desconto  : desconto declarado >= desconto_minimo_pct.
//  quente    : comunidade validou (temperatura Pelando / curtidas Promobit).
import { combina, excluidaPorVigia, chaveVigia, mediana, formataPreco as fmt } from './normalize.js';

const pct = (x) => Math.round(x * 100);

/**
 * @param {object} p
 * @param {Array} p.itens  saída de salvarOfertas (com id, nova, precoMudou, titulo_norm...)
 * @param {Array} p.vigias [{termos, excluir, preco_max}]
 * @param {object} p.regras config.regras
 * @param {Array} p.janela ofertas com preço na janela histórica [{id, titulo_norm, preco}]
 * @param {(id:number)=>number[]} p.precosAnterioresDe
 */
export function detectar({ itens, vigias, regras, janela, precosAnterioresDe }) {
  const alertas = [];
  const pctQuedaVigia = Math.min(100, Math.max(0, Number(regras.vigia_queda_minima_pct ?? regras.desconto_minimo_pct ?? 70)));
  const fatorVigia = 1 - pctQuedaVigia / 100;
  const preparadas = vigias.map((v) => ({ v, chave: chaveVigia(v), hist: janela.filter((o) => combina(v, o.titulo_norm)) }));

  for (const it of itens) {
    if (it.preco == null || it.ativa === false) continue;
    const mudou = it.nova || it.precoMudou;

    if (mudou) {
      for (const { v, chave, hist } of preparadas) {
        if (!combina(v, it.titulo_norm)) continue;
        const outros = hist.filter((o) => o.id !== it.id).map((o) => o.preco);
        let detalhe = null;
        if (v.preco_max != null) {
          // O teto definido pelo usuário prevalece sobre a comparação percentual.
          if (it.preco <= v.preco_max) detalhe = `abaixo do teto de ${fmt(v.preco_max)}`;
        } else if (outros.length >= regras.amostras_minimas) {
          const med = mediana(outros);
          if (med != null && it.preco <= med * fatorVigia) {
            detalhe = `${pct(1 - it.preco / med)}% abaixo da mediana (${fmt(med)}) de ${outros.length} ofertas`;
          }
        }
        if (detalhe) alertas.push({ oferta_id: it.id, motivo: `vigia:${chave}`, detalhe, prioridade: 3, preco: it.preco });
      }
    }

    // Se o título parece pertencer a uma vigia, mas bate em uma exclusão,
    // não deixa que alertas globais (desconto, histórico ou popularidade) tragam o acessório.
    const contradizVigia = vigias.some((v) => excluidaPorVigia(v, it.titulo_norm));
    if (regras.alertas_globais === false || it.preco < regras.preco_minimo || contradizVigia) continue;

    if (it.precoMudou) {
      const anteriores = precosAnterioresDe(it.id);
      if (anteriores.length) {
        const ref = mediana(anteriores);
        if (it.preco <= ref * regras.queda_historica) {
          alertas.push({ oferta_id: it.id, motivo: 'historico', detalhe: `caiu ${pct(1 - it.preco / ref)}% (antes ${fmt(ref)})`, prioridade: 2, preco: it.preco });
        }
      }
    }

    if (mudou && it.desconto_pct >= regras.desconto_minimo_pct && it.preco_antigo > it.preco) {
      alertas.push({ oferta_id: it.id, motivo: 'desconto', detalhe: `${Math.round(it.desconto_pct)}% de desconto (de ${fmt(it.preco_antigo)})`, prioridade: 2, preco: it.preco });
    }

    const limiar = it.fonte === 'pelando' ? regras.temperatura_quente : it.fonte === 'promobit' ? regras.curtidas_quente : Infinity;
    if ((it.temperatura ?? 0) >= limiar) {
      const detalhe = it.fonte === 'pelando' ? `${Math.round(it.temperatura)}° no Pelando` : `${Math.round(it.temperatura)} curtidas no Promobit`;
      alertas.push({ oferta_id: it.id, motivo: 'quente', detalhe, prioridade: 1, preco: it.preco });
    }
  }
  return alertas;
}
