import test from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco, salvarOfertas, ofertasJanela, precosAnteriores, precosNoPeriodo, criarAlerta, alertasPendentes } from '../src/db.js';
import { detectar } from '../src/detector.js';

const regras = {
  desconto_minimo_pct: 80,
  temperatura_quente: 500,
  curtidas_quente: 30,
  queda_historica: 0.50,
  queda_anormal_global: 0.30,
  detectar_anomalias_entre_lojas: true,
  comparaveis_minimo: 3,
  amostras_minimas: 3,
  historico_amostras_minimas: 2,
  janela_dias: 180,
  preco_minimo: 100,
  alertas_globais: true,
};

const oferta = (over) => ({
  fonte: 'promobit',
  fonte_id: '1',
  titulo: 'Placa de Vídeo RTX 4070 12GB',
  preco: 3000,
  url: 'https://exemplo/1',
  loja: 'Loja',
  temperatura: 0,
  ...over,
});

function rodar(db, itens, vigias = []) {
  return detectar({
    itens,
    vigias,
    regras,
    janela: ofertasJanela(db, regras.janela_dias),
    precosAnterioresDe: (id) => precosAnteriores(db, id, regras.janela_dias),
    precosHistoricosDe: (id) => precosNoPeriodo(db, id, regras.janela_dias),
  });
}

test('vigia com teto de preço', () => {
  const db = abrirBanco(':memory:');
  const itens = salvarOfertas(db, [oferta({ fonte_id: 'a', preco: 2900 }), oferta({ fonte_id: 'b', preco: 3500 })]);
  const al = rodar(db, itens, [{ termos: ['rtx 4070'], preco_max: 3000 }]);
  assert.equal(al.length, 1);
  assert.equal(al[0].motivo, 'vigia:rtx 4070');
  assert.equal(al[0].preco, 2900);
});

test('vigia sem teto: abaixo da mediana histórica', () => {
  const db = abrirBanco(':memory:');
  salvarOfertas(db, [oferta({ fonte_id: 'h1', preco: 3000 }), oferta({ fonte_id: 'h2', preco: 3100 }), oferta({ fonte_id: 'h3', preco: 3200 })]);
  const itens = salvarOfertas(db, [oferta({ fonte_id: 'nova', preco: 1400 })]);
  const al = rodar(db, itens, [{ termos: ['rtx 4070'] }]);
  assert.equal(al.length, 1);
  assert.match(al[0].detalhe, /abaixo da mediana/);
});

test('desconto declarado alto continua sendo um critério separado', () => {
  const db = abrirBanco(':memory:');
  const itens = salvarOfertas(db, [oferta({ fonte_id: 'd', titulo: 'Fone Bluetooth', preco: 100, preco_antigo: 400, desconto_pct: 85 })]);
  const al = rodar(db, itens);
  assert.deepEqual(al.map((a) => a.motivo), ['desconto']);
});

test('quente no Pelando tem prioridade baixa e não representa queda de preço', () => {
  const db = abrirBanco(':memory:');
  const itens = salvarOfertas(db, [oferta({ fonte: 'pelando', fonte_id: 'q', titulo: 'Monitor 27', preco: 800, temperatura: 800 })]);
  const al = rodar(db, itens);
  assert.deepEqual(al.map((a) => a.motivo), ['quente']);
  assert.equal(al[0].prioridade, 1);
});

test('historico: compara com a mediana de preços anteriores da mesma oferta', () => {
  const db = abrirBanco(':memory:');
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'k', titulo: 'SSD 2TB', preco: 1000 })]);
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'k', titulo: 'SSD 2TB', preco: 1100 })]);
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'k', titulo: 'SSD 2TB', preco: 900 })]);
  const itens = salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'k', titulo: 'SSD 2TB', preco: 450 })]);
  assert.equal(itens[0].precoMudou, true);
  assert.equal(itens[0].precoAnterior, 900);
  const al = rodar(db, itens);
  assert.deepEqual(al.map((a) => a.motivo), ['historico_50']);
  assert.match(al[0].detalhe, /55%/);
  assert.equal(al[0].prioridade, 2);
});

test('prioridade cresce conforme a queda histórica: 50, 60, 70, 80 e 90%', () => {
  const casos = [
    { preco: 500, queda: 50, prioridade: 2 },
    { preco: 400, queda: 60, prioridade: 3 },
    { preco: 300, queda: 70, prioridade: 4 },
    { preco: 200, queda: 80, prioridade: 5 },
    { preco: 100, queda: 90, prioridade: 6 },
  ];
  for (const caso of casos) {
    const db = abrirBanco(':memory:');
    salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'hist', titulo: 'Notebook Modelo XY', preco: 1000 })]);
    salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'hist', titulo: 'Notebook Modelo XY', preco: 1100 })]);
    salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'hist', titulo: 'Notebook Modelo XY', preco: 900 })]);
    const itens = salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'hist', titulo: 'Notebook Modelo XY', preco: caso.preco })]);
    const al = rodar(db, itens);
    const historico = al.find((a) => a.motivo.startsWith('historico_'));
    assert.ok(historico, 'deveria detectar queda de ' + caso.queda + '%');
    assert.equal(historico.prioridade, caso.prioridade);
  }
});

test('sem alerta para produtos abaixo de R$ 100 nem para item sem preço', () => {
  const db = abrirBanco(':memory:');
  const itens = salvarOfertas(db, [
    oferta({ fonte: 'pelando', fonte_id: 'x', titulo: 'Cabo', preco: 20, preco_antigo: 200, desconto_pct: 90, temperatura: 999 }),
    oferta({ fonte: 'promobit', fonte_id: 'y', titulo: 'Cupom', preco: null, temperatura: 999 }),
  ]);
  assert.equal(rodar(db, itens).length, 0);
});

test('criarAlerta não duplica e alertasPendentes ordena pela prioridade', () => {
  const db = abrirBanco(':memory:');
  const [it] = salvarOfertas(db, [oferta({ fonte_id: 'p' })]);
  assert.equal(criarAlerta(db, { oferta_id: it.id, motivo: 'quente', prioridade: 1 }), true);
  assert.equal(criarAlerta(db, { oferta_id: it.id, motivo: 'quente', prioridade: 1 }), false);
  assert.equal(criarAlerta(db, { oferta_id: it.id, motivo: 'anomalia_preco', prioridade: 6 }), true);
  const p = alertasPendentes(db, 10);
  assert.equal(p.length, 2);
  assert.equal(p[0].motivo, 'anomalia_preco');
});

test('detecta preço anormal em anúncio novo sem desconto declarado, comparando outras lojas', () => {
  const db = abrirBanco(':memory:');
  const tituloA = 'Smart TV Samsung 55 Crystal UHD 4K UN55DU8000';
  const tituloB = 'Samsung TV Crystal UHD 55 4K UN55DU8000 com brinde';
  salvarOfertas(db, [
    oferta({ fonte: 'promobit', fonte_id: 'r1', titulo: tituloA, preco: 2000, loja: 'Loja A' }),
    oferta({ fonte: 'gatry', fonte_id: 'r2', titulo: tituloB, preco: 1900, loja: 'Loja B' }),
    oferta({ fonte: 'pelando', fonte_id: 'r3', titulo: tituloA, preco: 2100, loja: 'Loja C' }),
  ]);
  const itens = salvarOfertas(db, [
    oferta({ fonte: 'kabum', fonte_id: 'nova', titulo: 'Samsung TV 55 Crystal UHD 4K UN55DU8000', preco: 350, loja: 'Loja D', desconto_pct: null, preco_antigo: null }),
  ]);
  const al = rodar(db, itens);
  assert.equal(al.length, 1);
  assert.equal(al[0].motivo, 'anomalia_preco_80');
  assert.match(al[0].detalhe, /83% abaixo da mediana/);
  assert.equal(al[0].prioridade, 5);
});


test('detecta queda de 50% ou 60% pelo histórico do mesmo produto em outras lojas', () => {
  for (const caso of [{ preco: 500, prioridade: 2 }, { preco: 400, prioridade: 3 }]) {
    const db = abrirBanco(':memory:');
    const titulo = 'Smart TV Samsung 55 Crystal UHD 4K UN55DU8000';
    const refs = [
      { fonte: 'promobit', fonte_id: 'a', loja: 'Loja A' },
      { fonte: 'gatry', fonte_id: 'b', loja: 'Loja B' },
      { fonte: 'pelando', fonte_id: 'c', loja: 'Loja C' },
    ];
    for (const ref of refs) {
      salvarOfertas(db, [oferta({ ...ref, titulo, preco: 1000 })]);
      salvarOfertas(db, [oferta({ ...ref, titulo, preco: 1100 })]);
      salvarOfertas(db, [oferta({ ...ref, titulo, preco: 900 })]);
    }
    const itens = salvarOfertas(db, [
      oferta({ fonte: 'kabum', fonte_id: 'nova', titulo, preco: caso.preco, loja: 'Loja D', desconto_pct: null, preco_antigo: null }),
    ]);
    const al = rodar(db, itens);
    const historicoProduto = al.find((a) => a.motivo.startsWith('historico_produto_'));
    assert.ok(historicoProduto, 'deveria detectar comparação histórica entre lojas');
    assert.equal(historicoProduto.prioridade, caso.prioridade);
  }
});

test('um mesmo anúncio pode gerar nova notificação quando a queda passa para uma faixa superior', () => {
  const db = abrirBanco(':memory:');
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'mudando', titulo: 'Notebook Modelo AB123', preco: 1000 })]);
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'mudando', titulo: 'Notebook Modelo AB123', preco: 1100 })]);
  salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'mudando', titulo: 'Notebook Modelo AB123', preco: 900 })]);

  const primeira = salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'mudando', titulo: 'Notebook Modelo AB123', preco: 450 })]);
  const alerta50 = rodar(db, primeira).find((a) => a.motivo === 'historico_50');
  assert.ok(alerta50);
  assert.equal(criarAlerta(db, alerta50), true);

  const segunda = salvarOfertas(db, [oferta({ fonte: 'kabum', fonte_id: 'mudando', titulo: 'Notebook Modelo AB123', preco: 200 })]);
  const alerta80 = rodar(db, segunda).find((a) => a.motivo === 'historico_80');
  assert.ok(alerta80);
  assert.equal(alerta80.prioridade, 5);
  assert.equal(criarAlerta(db, alerta80), true);
});

test('não compara variantes de armazenamento nem alerta com menos de três lojas', () => {
  const db = abrirBanco(':memory:');
  salvarOfertas(db, [
    oferta({ fonte: 'promobit', fonte_id: 'r1', titulo: 'SSD Kingston NV2 2TB M.2 NVMe', preco: 900, loja: 'Loja A' }),
    oferta({ fonte: 'gatry', fonte_id: 'r2', titulo: 'SSD Kingston NV2 2TB M.2 NVMe', preco: 850, loja: 'Loja B' }),
    oferta({ fonte: 'pelando', fonte_id: 'r3', titulo: 'SSD Kingston NV2 2TB M.2 NVMe', preco: 880, loja: 'Loja C' }),
  ]);
  const itens = salvarOfertas(db, [
    oferta({ fonte: 'kabum', fonte_id: 'nova', titulo: 'SSD Kingston NV2 1TB M.2 NVMe', preco: 150, loja: 'Loja D' }),
  ]);
  assert.equal(rodar(db, itens).some((a) => a.motivo.startsWith('anomalia_preco_')), false);
});
