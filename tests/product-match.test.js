import test from 'node:test';
import assert from 'node:assert/strict';
import { produtosEquivalentes, criarIndiceProdutos, buscarComparaveisProduto } from '../src/product-match.js';

test('reconhece o mesmo modelo apesar de palavras extras e ordem diferente', () => {
  const a = { id: 1, titulo: 'Smart TV Samsung 55 Crystal UHD 4K UN55DU8000' };
  const b = { id: 2, titulo: 'Samsung TV Crystal UHD 55 4K UN55DU8000 com brinde' };
  assert.equal(produtosEquivalentes(a, b), true);
});

test('não confunde capacidades diferentes do mesmo produto', () => {
  const a = { titulo: 'SSD Kingston NV2 2TB M.2 NVMe' };
  const b = { titulo: 'SSD Kingston NV2 1TB M.2 NVMe' };
  assert.equal(produtosEquivalentes(a, b), false);
});

test('não confunde modelos diferentes da mesma categoria', () => {
  const a = { titulo: 'Placa de vídeo NVIDIA GeForce RTX 4070 12GB' };
  const b = { titulo: 'Placa de vídeo AMD Radeon RX 7800 XT 16GB' };
  assert.equal(produtosEquivalentes(a, b), false);
});

test('índice recupera apenas anúncios equivalentes', () => {
  const historico = [
    { id: 1, titulo: 'Smart TV Samsung 55 Crystal UHD 4K UN55DU8000', preco: 2200 },
    { id: 2, titulo: 'Smart TV Samsung 65 Crystal UHD 4K UN65DU8000', preco: 2800 },
  ];
  const indice = criarIndiceProdutos(historico);
  const item = { id: 3, titulo: 'Samsung TV 55 Crystal UHD 4K UN55DU8000' };
  assert.deepEqual(buscarComparaveisProduto(item, indice).map((x) => x.id), [1]);
});
