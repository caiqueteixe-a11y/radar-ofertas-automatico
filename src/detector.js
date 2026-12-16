// Regras que decidem o que é "anormalmente barato".
import { combina, chaveVigia, mediana, formataPreco as fmt, normalizar } from './normalize.js';
import { criarIndiceProdutos, buscarComparaveisProduto } from './product-match.js';

const pct = (x) => Math.round(x * 100);

// Cada faixa pode gerar um novo aviso se o preço continuar caindo.
function faixaQueda(percentual) {
  if (percentual >= 90) return 90;
  if (percentual >= 80) return 80;
  if (percentual >= 70) return 70;
  if (percentual >= 60) return 60;
  return 50; // queda histórica entre 50% e 59%
}

function prioridadePorQueda(percentual) {
  const faixa = faixaQueda(percentual);
  return faixa === 90 ? 6 : faixa === 80 ? 5 : faixa === 70 ? 4 : faixa === 60 ? 3 : 2;
}

function motivoPorQueda(base, percentual) {
  return base + '_' + faixaQueda(percentual);
}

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

function historicosPorLoja(item, comparaveis, precosHistoricosDe, minimoAmostras) {
  const lojaAtual = normalizar(item.loja || '');
  const porLoja = new Map();

  for (const ref of comparaveis) {
    const loja = normalizar(ref.loja || '');
    if (lojaAtual && loja && loja === lojaAtual) continue;

    const precos = precosHistoricosDe(ref.id) || [];
    if (precos.length < minimoAmostras) continue;

    const chave = loja ? 'loja:' + loja : 'fonte:' + (ref.fonte || 'desconhecida');
    if (!porLoja.has(chave)) porLoja.set(chave, []);
    porLoja.get(chave).push(mediana(precos));
  }

  // Cada loja conta uma vez, mesmo que o produto tenha aparecido em mais de uma fonte.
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
export function detectar({ itens, vigias, regras, janela, precosAnterioresDe, precosHistoricosDe }) {
  const alertas = [];
  const preparadas = vigias.map((v) => ({ v, chave: chaveVigia(v), hist: janela.filter((o) => combina(v, o.titulo_norm)) }));
  const indiceProdutos = regras.detectar_anomalias_entre_lojas === false ? null : criarIndiceProdutos(janela);
  const minimoComparaveis = Math.max(2, Number(regras.comparaveis_minimo ?? regras.amostras_minimas ?? 3));
  const quedaAnormal = Number(regras.queda_anormal_global ?? 0.30);
  const quedaHistorica = Number(regras.queda_historica ?? 0.50);
  const minimoPreco = Number(regras.preco_minimo ?? 0);
  const minimoHistorico = Math.max(1, Number(regras.historico_amostras_minimas ?? 2));
  const diasHistorico = Number(regras.janela_dias ?? 180);

  for (const it of itens) {
    if (it.preco == null || it.ativa === false || Number(it.preco) < minimoPreco) continue;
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
          if (it.preco <= med * quedaHistorica) detalhe = pct(1 - it.preco / med) + '% abaixo da mediana (' + fmt(med) + ') de ' + outros.length + ' ofertas';
          else if (it.preco < min) detalhe = 'novo mínimo (anterior ' + fmt(min) + ')';
        }
        if (detalhe) alertas.push({ oferta_id: it.id, motivo: 'vigia:' + chave, detalhe, prioridade: 3, preco: it.preco });
      }
    }

    if (regras.alertas_globais === false) continue;

    // Anúncios novos também podem ser sinalizados quando ficam 70% ou mais
    // abaixo dos preços do mesmo modelo publicados por pelo menos 3 lojas.
    if (mudou && indiceProdutos) {
      const comparaveis = buscarComparaveisProduto(it, indiceProdutos);
      const referencias = precosPorLoja(it, comparaveis);
      if (referencias.length >= minimoComparaveis) {
        const referencia = mediana(referencias);
        if (referencia > 0 && it.preco <= referencia * quedaAnormal) {
          const queda = pct(1 - it.preco / referencia);
          alertas.push({
            oferta_id: it.id,
            motivo: motivoPorQueda('anomalia_preco', queda),
            detalhe: queda + '% abaixo da mediana de ' + referencias.length + ' lojas comparáveis (' + fmt(referencia) + ')',
            prioridade: prioridadePorQueda(queda),
            preco: it.preco,
          });
        }
      }
    }

    // Histórico do mesmo produto em outras lojas: também detecta uma queda
    // quando o anúncio atual tem ID novo e não possui histórico próprio.
    if (mudou && indiceProdutos && precosHistoricosDe) {
      const comparaveis = buscarComparaveisProduto(it, indiceProdutos);
      const referenciasHistoricas = historicosPorLoja(it, comparaveis, precosHistoricosDe, minimoHistorico);
      if (referenciasHistoricas.length >= minimoComparaveis) {
        const referencia = mediana(referenciasHistoricas);
        if (referencia > 0 && it.preco <= referencia * quedaHistorica) {
          const queda = pct(1 - it.preco / referencia);
          alertas.push({
            oferta_id: it.id,
            motivo: motivoPorQueda('historico_produto', queda),
            detalhe: 'queda de ' + queda + '% versus a mediana histórica do produto nos últimos ' + diasHistorico + ' dias (' + fmt(referencia) + '; ' + referenciasHistoricas.length + ' lojas)',
            prioridade: prioridadePorQueda(queda),
            preco: it.preco,
          });
        }
      }
    }

    // Histórico da mesma oferta: compara a queda com a mediana dos preços
    // observados nos últimos meses, nunca com o preço antigo declarado pela loja.
    if (it.precoMudou) {
      const anteriores = precosAnterioresDe(it.id);
      if (anteriores.length >= minimoHistorico) {
        const referencia = mediana(anteriores);
        if (referencia > 0 && it.preco <= referencia * quedaHistorica) {
          const queda = pct(1 - it.preco / referencia);
          alertas.push({
            oferta_id: it.id,
            motivo: motivoPorQueda('historico', queda),
            detalhe: 'queda de ' + queda + '% versus a mediana dos últimos ' + diasHistorico + ' dias (' + fmt(referencia) + '; ' + anteriores.length + ' preços anteriores)',
            prioridade: prioridadePorQueda(queda),
            preco: it.preco,
          });
        }
      }
    }

    // Desconto anunciado pela fonte continua como critério separado e de menor confiança.
    if (mudou && it.desconto_pct >= regras.desconto_minimo_pct && it.preco_antigo > it.preco) {
      alertas.push({ oferta_id: it.id, motivo: 'desconto', detalhe: Math.round(it.desconto_pct) + '% de desconto declarado (de ' + fmt(it.preco_antigo) + ')', prioridade: 2, preco: it.preco });
    }

    // "Quente" mede popularidade, não tamanho da queda de preço.
    // Fica abaixo dos alertas de queda para não esconder as melhores oportunidades.
    const limiar = it.fonte === 'pelando' ? regras.temperatura_quente : it.fonte === 'promobit' ? regras.curtidas_quente : Infinity;
    if ((it.temperatura ?? 0) >= limiar) {
      const detalhe = it.fonte === 'pelando' ? Math.round(it.temperatura) + '° no Pelando' : Math.round(it.temperatura) + ' curtidas no Promobit';
      alertas.push({ oferta_id: it.id, motivo: 'quente', detalhe, prioridade: 1, preco: it.preco });
    }
  }
  // Um único alerta por anúncio em cada varredura. Mantém a justificativa mais forte.
  // O sufixo de faixa (50/60/70/80/90) permite novo aviso quando a queda se intensifica.
  const pesoMotivo = (motivo) => {
    if (motivo.startsWith('anomalia_preco_')) return 5;
    if (motivo.startsWith('historico_produto_')) return 4;
    if (motivo.startsWith('historico_')) return 3;
    if (motivo.startsWith('vigia:')) return 2;
    if (motivo === 'desconto') return 1;
    return 0;
  };
  const melhores = new Map();
  for (const alerta of alertas) {
    const atual = melhores.get(alerta.oferta_id);
    if (!atual || alerta.prioridade > atual.prioridade
      || (alerta.prioridade === atual.prioridade && pesoMotivo(alerta.motivo) > pesoMotivo(atual.motivo))) {
      melhores.set(alerta.oferta_id, alerta);
    }
  }
  return [...melhores.values()];
}
