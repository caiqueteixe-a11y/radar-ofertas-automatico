import test from 'node:test';
import assert from 'node:assert/strict';
import { mapear } from '../src/sources/mercadolivre.js';
import { produtoUsado } from '../src/normalize.js';

test('mapeia anúncio do Mercado Livre com preço atual, preço anterior e vendedor', () => {
  const oferta = mapear({
    id: 'MLB1234567890',
    title: 'Smart TV 55 polegadas 4K',
    condition: 'new',
    price: 1799.9,
    original_price: 2499.9,
    permalink: 'https://produto.mercadolivre.com.br/MLB-1234567890',
    thumbnail: 'https://http2.mlstatic.com/foto-I.jpg',
    start_time: '2026-12-15T12:00:00.000Z',
    available_quantity: 12,
    seller: { nickname: 'LOJA-OFICIAL' },
  });

  assert.equal(oferta.fonte, 'mercadolivre');
  assert.equal(oferta.fonte_id, 'MLB1234567890');
  assert.equal(oferta.titulo, 'Smart TV 55 polegadas 4K');
  assert.equal(oferta.condicao, 'new');
  assert.equal(oferta.preco, 1799.9);
  assert.equal(oferta.preco_antigo, 2499.9);
  assert.equal(oferta.desconto_pct, 28);
  assert.equal(oferta.loja, 'Mercado Livre — LOJA-OFICIAL');
  assert.equal(oferta.url, 'https://produto.mercadolivre.com.br/MLB-1234567890');
  assert.equal(oferta.imagem, 'https://http2.mlstatic.com/foto-I.jpg');
  assert.equal(oferta.disponivel, true);
  assert.equal(oferta.ativa, true);
});

test('não mapeia item sem id ou título', () => {
  assert.equal(mapear({ title: 'Produto sem id', price: 50 }), null);
  assert.equal(mapear({ id: 'MLB1', price: 50 }), null);
});

test('marca anúncio sem estoque como indisponível', () => {
  const oferta = mapear({
    id: 'MLB2',
    title: 'Produto sem estoque',
    price: 100,
    available_quantity: 0,
  });
  assert.equal(oferta.disponivel, false);
});

test('marca anúncio com condição usada para descarte', () => {
  const oferta = mapear({
    id: 'MLB3',
    title: 'Smartphone topo de linha',
    condition: 'used',
    price: 900,
    available_quantity: 1,
  });
  assert.equal(produtoUsado(oferta), true);
});
