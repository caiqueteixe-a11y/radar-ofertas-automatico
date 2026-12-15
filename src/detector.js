// Regras que decidem o que é "anormalmente barato".
import { combina, chaveVigia, mediana, formataPreco as fmt, normalizar } from './normalize.js';
import { criarIndiceProdutos, buscarComparaveisProduto } from './product-match.js';

const pct = (x) => Math.round(x * 100);

function precosPorLoja(item, comparaveis) {
  const lojaAtual = normalizar(item.loja || '');
  const porLoja = new Map();

  for (const ref of comparaveis) {
    if (ref.preco == null || !Number.isFinite(Number(ref.preco))) continue;
    const loja = normalizar(ref.loja || '');
    if (lojaAtual && loja && loja === lojaAtual) continue;
    const chave = loja ? 'loja:' + loja : 'fonte:' + (ref.fonte || 'desconhecida');
    if (!porLoja.has(chave)) porLoja.set(chave, []);
    porLoja.get(chave).push(Number(ref.preco));
  }

  // Uma loja que aparece em mais de uma fonte vale como uma única referência.
  return [...porLoja.values()].map((valores) => mediana(valores)).filter(Number.isFinite);
}

/**
 * @param {object} p
 * @param {Array} p.itens saída de salvarOfertas
 * @param {Array} p.vigias [{termos, excluir, preco_max}]
 * @param {object} p.regras config.regras
 * @param {Array} p.janela ofertas com preço na janela histórica
 * @param {(id:number)=>number[]} p.precosAnterioresDe
 */
export function detectar({ itens, vigias, regras, janela, precosAnterioresDe }) {
  const alertas = [];
  const preparadas = vigias.map((v) => ({ v, chave: chaveVigia(v), hist: janela.filter((o) => combina(v, o.titulo_norm)) }));
  const indiceProdutos = regras.detectar_anomalias_entre_lojas === false ? null : criarIndiceProdutos(janela);
  const minimoComparaveis = Math.max(2, Number(regras.comparaveis_minimo ?? regras.amostras_minimas ?? 3));
  const quedaAnormal = Number(regras.queda_anormal_global ?? regras.queda_historica ?? 0.20);

  for (const it of itens) {
    if (it.preco == null || it.ativa === false) continue;
    const mudou = it.nova || it.precoMudou;

    if (mudou) {
      for (const { v, chave, hist } of preparadas) {
        if (!combina(v, it.titulo_norm)) continue;
        const outros = hist.filter((o) => o.id !== it.id).map((o) => o.preco);
        let detalhe = null;
        if (v.preco_max != null) {
          if (it.preco <= v.preco_max) detalhe = 'abaixo do teto de ' + fmt(v.preco_max);
        } else if (outros.length >= regras.amostras_minimas) {
          const med = mediana(outros);
          const min = Math.min(...outros);
          if (it.preco <= med * regras.queda_historica) detalhe = pct(1 - it.preco / med) + '% abaixo da mediana (' + fmt(med) + ') de ' + outros.length + ' ofertas';
          else if (it.preco < min) detalhe = 'novo mínimo (anterior ' + fmt(min) + ')';
        }
        if (detalhe) alertas.push({ oferta_id: it.id, motivo: 'vigia:' + chave, detalhe, prioridade: 3, preco: it.preco });
      }
    }

    if (regras.alertas_globais === false || it.preco < regras.preco_minimo) continue;

    // Compara também anúncios novos com o mesmo produto publicado por outras lojas.
    // Não depende de desconto declarado nem de o mesmo anúncio já ter sido visto antes.
    if (mudou && indiceProdutos) {
      const comparaveis = buscarComparaveisProduto(it, indiceProdutos);
      const referencias = precosPorLoja(it, comparaveis);
      if (referencias.length >= minimoComparaveis) {
        const referencia = mediana(referencias);
        if (referencia > 0 && it.preco <= referencia * quedaAnormal) {
          const queda = pct(1 - it.preco / referencia);
          alertas.push({
            oferta_id: it.id,
            motivo: 'anomalia_preco',
            detalhe: 'possível preço anormal: ' + queda + '% abaixo da mediana de ' + referencias.length + ' lojas comparáveis (' + fmt(referencia) + ')',
            prioridade: 4,
            preco: it.preco,
          });
        }
      }
    }

    if (it.precoMudou) {
      const anteriores = precosAnterioresDe(it.id);
      if (anteriores.length) {
        const ref = mediana(anteriores);
        if (it.preco <= ref * regras.queda_historica) {
          alertas.push({ oferta_id: it.id, motivo: 'historico', detalhe: 'caiu ' + pct(1 - it.preco / ref) + '% (antes ' + fmt(ref) + ')', prioridade: 2, preco: it.preco });
        }
      }
    }

    if (mudou && it.desconto_pct >= regras.desconto_minimo_pct && it.preco_antigo > it.preco) {
      alertas.push({ oferta_id: it.id, motivo: 'desconto', detalhe: Math.round(it.desconto_pct) + '% de desconto (de ' + fmt(it.preco_antigo) + ')', prioridade: 2, preco: it.preco });
    }

    const limiar = it.fonte === 'pelando' ? regras.temperatura_quente : it.fonte === 'promobit' ? regras.curtidas_quente : Infinity;
    if ((it.temperatura ?? 0) >= limiar) {
      const detalhe = it.fonte === 'pelando' ? Math.round(it.temperatura) + '° no Pelando' : Math.round(it.temperatura) + ' curtidas no Promobit';
      alertas.push({ oferta_id: it.id, motivo: 'quente', detalhe, prioridade: 1, preco: it.preco });
    }
  }
  return alertas;
}
